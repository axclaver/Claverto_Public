import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { simpleParser } from 'mailparser'
import { unwrapNew } from '../src/unwrap.js'
import { loadStoplist, prefilterReady, filterReason, hasPhoneNumber, NOREPLY_RE } from '../src/prefilter.js'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.dirname(testDir)
const fixturesDir = path.join(testDir, 'fixtures')
const schema = fs.readFileSync(path.join(repoRoot, 'schema.sql'), 'utf8')

function makeDb() {
  const db = new Database(':memory:')
  db.exec(schema)
  db.prepare('INSERT INTO clients (alias_email, client_domain, client_name) VALUES (?, ?, ?)').run('acme@claverto.com', 'acme.com', 'Acme GmbH')
  return db
}

function headerValue(headers, key) {
  const v = headers.get(key)
  if (v === undefined) return null
  const value = Array.isArray(v) ? v[0] : v
  if (value && Array.isArray(value.value)) return value.value[0]?.address ?? value.text ?? null
  return String(value).trim() || null
}

async function loadFixture(db, name) {
  const raw = fs.readFileSync(path.join(fixturesDir, name), 'utf8')
  const parsed = await simpleParser(raw)
  const message_id = parsed.messageId
  const envelope_from = parsed.from?.value?.[0]?.address?.toLowerCase() ?? null
  const envelope_from_domain = envelope_from ? envelope_from.slice(envelope_from.lastIndexOf('@') + 1) : null
  const delivered_to = headerValue(parsed.headers, 'delivered-to') ?? headerValue(parsed.headers, 'x-original-to') ?? headerValue(parsed.headers, 'to')
  const subject = parsed.subject ?? null
  const body_text = parsed.text ?? ''
  const received_at = parsed.date instanceof Date && !isNaN(parsed.date) ? parsed.date.toISOString() : null
  const raw_headers = (parsed.headerLines || []).map(h => h.line).join('\n')
  const info = db.prepare("INSERT INTO emails (message_id, envelope_from, envelope_from_domain, delivered_to, subject, body_text, received_at, raw_headers, stage) VALUES (@message_id, @envelope_from, @envelope_from_domain, @delivered_to, @subject, @body_text, @received_at, @raw_headers, 'new')").run({ message_id, envelope_from, envelope_from_domain, delivered_to, subject, body_text, received_at, raw_headers })
  return info.lastInsertRowid
}

function row(db, id) {
  return db.prepare('SELECT * FROM emails WHERE id = ?').get(id)
}

function gate(code, msg) {
  console.log(`${code} PASS — ${msg}`)
}

function prep(db) {
  loadStoplist(db)
  unwrapNew(db)
}

test('M2-G1 stoplist domain filtered as stoplist_domain', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'pf-stoplist.eml')
  prep(db)
  prefilterReady(db)
  const r = row(db, id)
  assert.equal(r.stage, 'filtered')
  assert.equal(r.filter_reason, 'stoplist_domain')
  assert.equal(r.real_from_domain, 'linkedin.com')
  assert.equal(db.prepare('SELECT COUNT(*) c FROM stoplist').get().c, 14)
  gate('M2-G1', `stage=${r.stage} filter_reason=${r.filter_reason} real_from_domain=${r.real_from_domain}`)
})

test('M2-G2 noreply sender filtered as noreply_sender', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'pf-noreply.eml')
  prep(db)
  prefilterReady(db)
  const r = row(db, id)
  assert.equal(r.stage, 'filtered')
  assert.equal(r.filter_reason, 'noreply_sender')
  gate('M2-G2', `stage=${r.stage} filter_reason=${r.filter_reason} real_from_address=${r.real_from_address}`)
})

test('M2-G3 list-unsubscribe header filtered as automated_header', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'pf-list-unsubscribe.eml')
  prep(db)
  prefilterReady(db)
  const r = row(db, id)
  assert.equal(r.stage, 'filtered')
  assert.equal(r.filter_reason, 'automated_header')
  gate('M2-G3', `stage=${r.stage} filter_reason=${r.filter_reason} real_from_domain=${r.real_from_domain}`)
})

test('M2-G4 short body filtered as body_too_short', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'pf-short-body.eml')
  prep(db)
  prefilterReady(db)
  const r = row(db, id)
  assert.equal(r.stage, 'filtered')
  assert.equal(r.filter_reason, 'body_too_short')
  assert.equal(r.body_clean.trim().length, 20)
  gate('M2-G4', `stage=${r.stage} filter_reason=${r.filter_reason} body_len=${r.body_clean.trim().length}`)
})

test('M2-G5 no buying signal filtered as no_contact_signal', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'pf-no-signal.eml')
  prep(db)
  prefilterReady(db)
  const r = row(db, id)
  assert.equal(r.stage, 'filtered')
  assert.equal(r.filter_reason, 'no_contact_signal')
  assert.ok(r.body_clean.trim().length >= 40)
  gate('M2-G5', `stage=${r.stage} filter_reason=${r.filter_reason} body_len=${r.body_clean.trim().length}`)
})

test('M2-G6 genuine lead stays ready', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'pf-lead.eml')
  prep(db)
  assert.equal(row(db, id).stage, 'ready')
  const counts = prefilterReady(db)
  const r = row(db, id)
  assert.equal(r.stage, 'ready')
  assert.equal(r.filter_reason, null)
  assert.equal(counts.processed, 1)
  assert.equal(counts.filtered, 0)
  assert.equal(counts.passed, 1)
  gate('M2-G6', `stage=${r.stage} filter_reason=${r.filter_reason} counts=${JSON.stringify(counts)}`)
})

test('M2-G7 non-ready stages untouched', async () => {
  const db = makeDb()
  const other = {
    unknown: await loadFixture(db, 'unknown-alias.eml'),
    unwrap_failed: await loadFixture(db, 'plain-not-forwarded.eml'),
    self_forward: await loadFixture(db, 'self-forward.eml')
  }
  const noSignalId = await loadFixture(db, 'pf-no-signal.eml')
  prep(db)
  const snapshots = {
    unknown: row(db, other.unknown),
    unwrap_failed: row(db, other.unwrap_failed),
    self_forward: row(db, other.self_forward)
  }
  assert.equal(snapshots.unknown.stage, 'unknown_client')
  assert.equal(snapshots.unwrap_failed.stage, 'unwrap_failed')
  assert.equal(snapshots.self_forward.stage, 'self_forward')
  const counts = prefilterReady(db)
  assert.equal(counts.processed, 1)
  const ns = row(db, noSignalId)
  assert.equal(ns.stage, 'filtered')
  assert.equal(ns.filter_reason, 'no_contact_signal')
  assert.deepEqual(row(db, other.unknown), snapshots.unknown)
  assert.deepEqual(row(db, other.unwrap_failed), snapshots.unwrap_failed)
  assert.deepEqual(row(db, other.self_forward), snapshots.self_forward)
  gate('M2-G7', `processed=${counts.processed} unknown=${snapshots.unknown.stage} unwrap_failed=${snapshots.unwrap_failed.stage} self_forward=${snapshots.self_forward.stage} pf_no_signal=${ns.stage}`)
})

test('M2-G8 idempotent rerun', async () => {
  const db = makeDb()
  const fixtures = ['pf-stoplist.eml', 'pf-noreply.eml', 'pf-list-unsubscribe.eml', 'pf-short-body.eml', 'pf-no-signal.eml', 'pf-lead.eml']
  for (const f of fixtures) await loadFixture(db, f)
  prep(db)
  const c1 = prefilterReady(db)
  assert.equal(c1.processed, 6)
  assert.equal(c1.filtered, 5)
  assert.equal(c1.passed, 1)
  const before = db.prepare('SELECT * FROM emails ORDER BY id').all()
  const c2 = prefilterReady(db)
  assert.equal(c2.processed, 1)
  assert.equal(c2.filtered, 0)
  assert.equal(c2.passed, 1)
  assert.equal(db.prepare('SELECT COUNT(*) c FROM emails').get().c, 6)
  assert.deepEqual(db.prepare('SELECT * FROM emails ORDER BY id').all(), before)
  const addedAgain = loadStoplist(db)
  assert.equal(addedAgain, 0)
  assert.equal(db.prepare('SELECT COUNT(*) c FROM stoplist').get().c, 14)
  gate('M2-G8', `c1=${JSON.stringify(c1)} c2=${JSON.stringify(c2)} stoplist_added_again=${addedAgain}`)
})

test('extra filterReason subject never consulted', () => {
  const reason = filterReason({ real_from_address: 'lead@buyer.example', real_from_domain: 'buyer.example', body_clean: 'Hi, what is your pricing for a 3-month project?', raw_headers: 'Subject: unsubscribe newsletter' }, new Set())
  assert.equal(reason, null)
})

test('extra filterReason precedence bulk automated', () => {
  const reason = filterReason({ real_from_address: 'editor@newsletter.example', real_from_domain: 'newsletter.example', body_clean: 'Hi, what is your pricing?', raw_headers: 'Precedence: bulk' }, new Set())
  assert.equal(reason, 'automated_header')
})

test('extra filterReason auto-submitted no not automated', () => {
  const reason = filterReason({ real_from_address: 'assistant@office.example', real_from_domain: 'office.example', body_clean: 'Hi, what is your pricing for a 3-month project?', raw_headers: 'Auto-Submitted: no' }, new Set())
  assert.equal(reason, null)
})

test('extra filterReason auto-submitted auto-replied automated', () => {
  const reason = filterReason({ real_from_address: 'mailer@office.example', real_from_domain: 'office.example', body_clean: 'Hi, what is your pricing?', raw_headers: 'Auto-Submitted: auto-replied' }, new Set())
  assert.equal(reason, 'automated_header')
})

test('extra filterReason do-not-reply sender', () => {
  const reason = filterReason({ real_from_address: 'do-not-reply@x.example', real_from_domain: 'x.example', body_clean: 'Hi, what is your pricing for a 3-month project?', raw_headers: null }, new Set())
  assert.equal(reason, 'noreply_sender')
})

test('extra filterReason notifications sender', () => {
  const reason = filterReason({ real_from_address: 'notifications@x.example', real_from_domain: 'x.example', body_clean: 'Hi, what is your pricing for a 3-month project?', raw_headers: null }, new Set())
  assert.equal(reason, 'noreply_sender')
})

test('extra filterReason second email only is a contact signal', () => {
  const reason = filterReason({ real_from_address: 'chatty@human.example', real_from_domain: 'human.example', body_clean: 'Please contact me at other@person.example if you need anything', raw_headers: null }, new Set())
  assert.equal(reason, null)
})

test('extra hasPhoneNumber ISO date is not a phone, real numbers are', () => {
  assert.equal(hasPhoneNumber('Deadline 2026-10-19 09'), false)
  assert.equal(hasPhoneNumber('Deadline 2026-10-19 09:30'), false)
  assert.equal(hasPhoneNumber('Reach me at +1 415 555 0132'), true)
  assert.equal(hasPhoneNumber('Office: (212) 555-0147'), true)
  assert.equal(hasPhoneNumber('Mobile +49 171 5551234'), true)
  const reason = filterReason({ real_from_address: 'chatty@human.example', real_from_domain: 'human.example', body_clean: 'Deadline 2026-10-19 09 for the conference slides, thank you again for everything.', raw_headers: null }, new Set())
  assert.equal(reason, 'no_contact_signal')
})

test('extra support@ sender with buying signal stays ready', async () => {
  assert.equal(NOREPLY_RE.test('support'), false)
  const reason = filterReason({ real_from_address: 'support@realagency.com', real_from_domain: 'realagency.com', body_clean: 'Hi, we are interested in a quote for a 3-month project. Can you send pricing?', raw_headers: null }, new Set())
  assert.equal(reason, null)
})
