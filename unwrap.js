export const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/
export const PUBLIC_PROVIDERS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com'])

export function isClientAddress(address, client) {
  const addr = (address || '').trim().toLowerCase()
  if (!addr) return false
  const clientEmail = (client.client_email || '').trim().toLowerCase()
  if (clientEmail) return addr === clientEmail
  const clientDomain = (client.client_domain || '').trim().toLowerCase()
  if (!clientDomain || PUBLIC_PROVIDERS.has(clientDomain)) return false
  return addr.slice(addr.lastIndexOf('@') + 1) === clientDomain
}

export function isSelfForward(realFromAddress, realFromDomain, client) {
  const address = (realFromAddress || '').trim().toLowerCase()
  const domain = (realFromDomain || '').trim().toLowerCase()
  if (address === (client.alias_email || '').trim().toLowerCase()) return true
  if (domain === 'claverto.com') return true
  return isClientAddress(address, client)
}

export const FWD_SUBJECT_RE = /^(Fwd?|FW|TR|WG|RV):\s*/i

const QUOTE_RE = /^(\s*>)+\s?/
const FORWARD_MARKER_RE = /-{2,}\s*Forwarded message\s*-{2,}/i
const BEGIN_MARKER_RE = /^Begin forwarded message:/i
const ORIGINAL_MARKER_RE = /^-{2,}\s*Original Message\s*-{2,}/i
const HEADER_RE = /^(From|Date|Sent|Subject|To|Cc|Reply-To):\s*(.*)$/i

export function getHeader(rawHeaders, name) {
  if (!rawHeaders) return null
  const unfolded = String(rawHeaders).replace(/\r?\n[ \t]+/g, ' ')
  const lines = unfolded.split(/\r?\n/)
  const re = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':', 'i')
  for (const line of lines) {
    if (re.test(line)) return line.slice(line.indexOf(':') + 1).trim() || null
  }
  return null
}

export function firstEmail(str) {
  if (!str) return null
  const m = EMAIL_RE.exec(String(str))
  if (!m) return null
  return m[0].toLowerCase().replace(/\.+$/, '')
}

export function domainOf(address) {
  if (!address) return null
  const s = String(address)
  const at = s.lastIndexOf('@')
  if (at === -1) return null
  return s.slice(at + 1).toLowerCase() || null
}

export function findForwardBlocks(lines) {
  const starts = []
  for (let i = 0; i < lines.length; i++) {
    const stripped = lines[i].replace(QUOTE_RE, '')
    const isMarker =
      FORWARD_MARKER_RE.test(stripped) ||
      BEGIN_MARKER_RE.test(stripped) ||
      ORIGINAL_MARKER_RE.test(stripped)
    if (isMarker) {
      starts.push(i)
      continue
    }
    if (!/^From:\s*.+$/.test(stripped)) continue
    let nextHasSentOrDate = false
    for (let j = 1; j <= 4; j++) {
      const next = lines[i + j]
      if (next === undefined) break
      if (/^(Sent|Date):/.test(next.replace(QUOTE_RE, ''))) {
        nextHasSentOrDate = true
        break
      }
    }
    if (!nextHasSentOrDate) continue
    const last = starts[starts.length - 1]
    if (last !== undefined && i - last <= 2) {
      let directlyAfter = true
      for (let k = last + 1; k < i; k++) {
        if (!/^\s*$/.test(lines[k].replace(QUOTE_RE, ''))) {
          directlyAfter = false
          break
        }
      }
      if (directlyAfter) continue
    }
    starts.push(i)
  }
  return starts
}

export function parseForwardBlock(lines, start) {
  const headers = {}
  let i = start
  const firstStripped = String(lines[start] ?? '').replace(QUOTE_RE, '')
  const isMarker =
    FORWARD_MARKER_RE.test(firstStripped) ||
    BEGIN_MARKER_RE.test(firstStripped) ||
    ORIGINAL_MARKER_RE.test(firstStripped)
  if (isMarker) i = start + 1
  while (i < lines.length && /^\s*$/.test(String(lines[i]).replace(QUOTE_RE, ''))) i++
  let lastKey = null
  let lastHeaderIndex = -1
  while (i < lines.length) {
    const line = lines[i]
    const stripped = line.replace(QUOTE_RE, '')
    if (/^\s*$/.test(stripped)) break
    const m = HEADER_RE.exec(stripped)
    if (m) {
      const key = m[1].toLowerCase()
      const target = key === 'sent' && headers.date === undefined ? 'date' : key
      if (headers[target] === undefined) headers[target] = m[2]
      lastKey = target
      lastHeaderIndex = i
      i++
      continue
    }
    if (lastKey !== null && /^\s/.test(line)) {
      headers[lastKey] += ' ' + stripped.trim()
      i++
      continue
    }
    break
  }
  return { headers, end: lastHeaderIndex >= 0 ? lastHeaderIndex : start }
}

export function trimQuotedTail(text) {
  if (!text) return ''
  const lines = String(text).split(/\r?\n/)
  while (lines.length > 0) {
    const line = lines[lines.length - 1]
    if (
      /^\s*>/.test(line) ||
      /^\s*$/.test(line) ||
      /^-- $/.test(line) ||
      /^On .+wrote:\s*$/.test(line)
    ) {
      lines.pop()
    } else {
      break
    }
  }
  return lines.join('\n')
}

export function unwrapEmail(row, client) {
  const raw = row.raw_headers ?? ''
  let method = null
  let realFrom = null
  const xff = getHeader(raw, 'X-Forwarded-For')
  if (firstEmail(xff)) {
    method = 'x-forwarded-for'
    realFrom = firstEmail(xff)
  } else {
    const replyTo = firstEmail(getHeader(raw, 'Reply-To'))
    if (replyTo && !isClientAddress(replyTo, client)) {
      method = 'reply-to'
      realFrom = replyTo
    } else {
      const xo = firstEmail(getHeader(raw, 'X-Original-From') ?? getHeader(raw, 'X-Original-Sender'))
      if (xo) {
        method = 'x-original-from'
        realFrom = xo
      }
    }
  }

  const lines = (row.body_text || '').split(/\r?\n/)
  const starts = findForwardBlocks(lines)
  let block = null
  if (starts.length > 0) {
    block = parseForwardBlock(lines, starts[starts.length - 1])
  }

  let bodyUnwrapConfident = 1
  if (!realFrom && block) {
    const bf = firstEmail(block.headers.from)
    if (bf) {
      realFrom = bf
      method = 'body'
      bodyUnwrapConfident = 0
    }
  }

  let realSubject = row.subject ?? null
  if (
    FWD_SUBJECT_RE.test(row.subject ?? '') &&
    block &&
    block.headers.subject !== undefined &&
    String(block.headers.subject).trim() !== ''
  ) {
    realSubject = String(block.headers.subject).trim()
  }

  let bodyClean
  if (block) {
    bodyClean = trimQuotedTail(lines.slice(block.end + 1).join('\n')).trim()
  } else {
    bodyClean = trimQuotedTail(row.body_text || '').trim()
  }
  if (bodyClean === '') {
    bodyClean = row.body_text
    if (row.body_text) bodyUnwrapConfident = 0
  }

  if (!realFrom) {
    return {
      stage: 'unwrap_failed',
      real_from_address: null,
      real_from_domain: null,
      unwrap_method: null,
      real_subject: realSubject,
      body_clean: bodyClean,
      body_unwrap_confident: bodyUnwrapConfident
    }
  }

  const realFromAddress = realFrom.toLowerCase()
  const realFromDomain = domainOf(realFrom)
  const stage = isSelfForward(realFromAddress, realFromDomain, client) ? 'self_forward' : 'ready'
  return {
    stage,
    real_from_address: realFromAddress,
    real_from_domain: realFromDomain,
    unwrap_method: method,
    real_subject: realSubject,
    body_clean: bodyClean,
    body_unwrap_confident: bodyUnwrapConfident
  }
}

export function unwrapNew(db) {
  const clients = db.prepare('SELECT id, alias_email, client_domain, client_email FROM clients WHERE active = 1').all()
  const clientMap = new Map()
  for (const c of clients) clientMap.set(c.alias_email.toLowerCase(), c)

  const rows = db.prepare("SELECT id, delivered_to, subject, body_text, raw_headers FROM emails WHERE stage = 'new' ORDER BY id ASC").all()

  const setUnknown = db.prepare("UPDATE emails SET stage = 'unknown_client', client_id = NULL, unwrapped_at = @now WHERE id = @id")
  const setResult = db.prepare('UPDATE emails SET client_id = @client_id, stage = @stage, real_from_address = @real_from_address, real_from_domain = @real_from_domain, unwrap_method = @unwrap_method, real_subject = @real_subject, body_clean = @body_clean, body_unwrap_confident = @body_unwrap_confident, unwrapped_at = @now WHERE id = @id')
  const setError = db.prepare("UPDATE emails SET stage = 'parse_error', client_id = @client_id, unwrapped_at = @now WHERE id = @id")

  const counts = { ready: 0, self_forward: 0, unwrap_failed: 0, unknown_client: 0, parse_error: 0, processed: rows.length }

  for (const row of rows) {
    const now = new Date().toISOString()
    let client = null
    try {
      client = clientMap.get(firstEmail(row.delivered_to) ?? '')
      if (!client) {
        setUnknown.run({ id: row.id, now })
        counts.unknown_client++
        continue
      }
      const result = unwrapEmail(row, client)
      setResult.run({ ...result, client_id: client.id, id: row.id, now })
      counts[result.stage]++
    } catch (err) {
      setError.run({ id: row.id, client_id: client?.id ?? null, now })
      counts.parse_error++
      console.error(`unwrap: parse_error on email ${row.id}: ${err.message}`)
    }
  }
  return counts
}
