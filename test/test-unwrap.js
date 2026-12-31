import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { simpleParser } from 'mailparser'
import { unwrapNew } from '../src/unwrap.js'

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

test('M15-G1 gmail forward', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'gmail-forward.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'ready')
  assert.equal(r.real_from_address, 'tom@prospect.io')
  assert.equal(r.real_from_domain, 'prospect.io')
  assert.equal(r.unwrap_method, 'body')
  assert.equal(r.body_unwrap_confident, 0)
  assert.equal(r.real_subject, 'Partnership inquiry')
  assert.ok(r.body_clean.startsWith('Hi Jane,'))
  assert.ok(!r.body_clean.includes('Forwarded message'))
  assert.ok(!r.body_clean.includes('FYI'))
  assert.equal(r.client_id, 1)
  assert.ok(r.unwrapped_at)
  gate('M15-G1', `real_from_address=${r.real_from_address} unwrap_method=${r.unwrap_method} stage=${r.stage}`)
})

test('M15-G2 outlook forward', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'outlook-forward.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'ready')
  assert.equal(r.real_from_address, 'maria.buyer@buyerco.com')
  assert.equal(r.unwrap_method, 'body')
  assert.equal(r.real_subject, 'Quote request for 500 units')
  assert.ok(r.body_clean.startsWith('Hello Jane,'))
  assert.ok(!r.body_clean.includes('Sent:'))
  gate('M15-G2', `real_from_address=${r.real_from_address} unwrap_method=${r.unwrap_method} stage=${r.stage}`)
})

test('M15-G3 apple forward', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'apple-forward.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'ready')
  assert.equal(r.real_from_address, 'ken@leadcorp.co.uk')
  assert.equal(r.real_subject, 'Demo booking')
  assert.ok(r.body_clean.startsWith('Hi,'))
  assert.ok(!r.body_clean.includes('Begin forwarded message'))
  gate('M15-G3', `real_from_address=${r.real_from_address} unwrap_method=${r.unwrap_method} stage=${r.stage}`)
})

test('M15-G4 3-deep chain takes deepest sender', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'chain-3deep.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'ready')
  assert.equal(r.real_from_address, 'dave@origin.com')
  assert.notEqual(r.real_from_address, 'bob@middle.org')
  assert.notEqual(r.real_from_address, 'carol@relay.net')
  assert.equal(r.real_subject, 'Original ask')
  assert.ok(r.body_clean.startsWith('Hello, I am the original sender'))
  gate('M15-G4', `real_from_address=${r.real_from_address} unwrap_method=${r.unwrap_method} stage=${r.stage}`)
})

test('M15-G5 plain not forwarded unwrap_failed', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'plain-not-forwarded.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'unwrap_failed')
  assert.equal(r.real_from_address, null)
  assert.equal(r.real_from_domain, null)
  assert.equal(r.unwrap_method, null)
  assert.notEqual(r.real_from_address, 'jane@acme.com')
  assert.equal(r.client_id, 1)
  assert.equal(r.body_clean, r.body_text.trim())
  assert.ok(r.body_clean.length > 0)
  assert.ok(r.unwrapped_at)
  gate('M15-G5', `stage=${r.stage} real_from_address=${r.real_from_address} client_id=${r.client_id}`)
})

test('M15-G6 self forward', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'self-forward.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'self_forward')
  assert.equal(r.real_from_address, 'bob@acme.com')
  assert.equal(r.real_from_domain, 'acme.com')
  assert.equal(r.client_id, 1)
  gate('M15-G6', `real_from_address=${r.real_from_address} unwrap_method=${r.unwrap_method} stage=${r.stage}`)
})

test('M15-G7 unknown alias', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'unknown-alias.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'unknown_client')
  assert.equal(r.client_id, null)
  assert.equal(r.real_from_address, null)
  assert.ok(r.unwrapped_at)
  gate('M15-G7', `stage=${r.stage} client_id=${r.client_id}`)
})

test('M15-G8 idempotent', async () => {
  const db = makeDb()
  const fixtures = ['gmail-forward.eml', 'outlook-forward.eml', 'apple-forward.eml', 'chain-3deep.eml', 'plain-not-forwarded.eml', 'self-forward.eml', 'unknown-alias.eml', 'header-xff.eml', 'header-replyto.eml', 'header-replyto-own-domain.eml', 'priority-xff-vs-body.eml', 'priority-xoriginal-vs-body.eml']
  for (const f of fixtures) await loadFixture(db, f)
  const counts1 = unwrapNew(db)
  const before = db.prepare('SELECT * FROM emails ORDER BY id').all()
  const counts2 = unwrapNew(db)
  const after = db.prepare('SELECT * FROM emails ORDER BY id').all()
  assert.equal(counts2.processed, 0)
  for (const key of ['ready', 'self_forward', 'unwrap_failed', 'unknown_client', 'parse_error']) {
    assert.equal(counts2[key], 0)
  }
  assert.deepEqual(after, before)
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM emails').get().c, 12)
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM emails WHERE stage = 'new'").get().c, 0)
  gate('M15-G8', `counts1=${JSON.stringify(counts1)} counts2=${JSON.stringify(counts2)}`)
})

test('M15-G9 X-Forwarded-For header beats body block', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'priority-xff-vs-body.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'ready')
  assert.equal(r.unwrap_method, 'x-forwarded-for')
  assert.equal(r.real_from_address, 'hana@header-wins.example')
  assert.notEqual(r.real_from_address, 'bodo@body-loses.example')
  assert.equal(r.body_unwrap_confident, 1)
  assert.equal(r.real_subject, 'Priority check')
  assert.ok(r.body_clean.startsWith('Hello Jane,'))
  gate('M15-G9', `real_from_address=${r.real_from_address} unwrap_method=${r.unwrap_method} body_unwrap_confident=${r.body_unwrap_confident} (body block had bodo@body-loses.example)`)
})

test('M15-G10 X-Original-From header beats body block', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'priority-xoriginal-vs-body.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'ready')
  assert.equal(r.unwrap_method, 'x-original-from')
  assert.equal(r.real_from_address, 'oskar@original-wins.example')
  assert.notEqual(r.real_from_address, 'bea@body-loses.example')
  assert.notEqual(r.real_from_address, 'jane@acme.com')
  assert.equal(r.body_unwrap_confident, 1)
  gate('M15-G10', `real_from_address=${r.real_from_address} unwrap_method=${r.unwrap_method} (body block had bea@body-loses.example, Reply-To on own domain skipped)`)
})

test('extra header x-forwarded-for wins over body', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'header-xff.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'ready')
  assert.equal(r.real_from_address, 'pat@partner.example')
  assert.equal(r.unwrap_method, 'x-forwarded-for')
  assert.equal(r.body_unwrap_confident, 1)
  assert.equal(r.body_clean, 'Can you send pricing?')
})

test('extra reply-to header', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'header-replyto.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'ready')
  assert.equal(r.real_from_address, 'sam@vendor.example')
  assert.equal(r.unwrap_method, 'reply-to')
})

test('extra reply-to own domain skipped, x-original-from used', async () => {
  const db = makeDb()
  const id = await loadFixture(db, 'header-replyto-own-domain.eml')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'ready')
  assert.equal(r.real_from_address, 'olga@origin.example')
  assert.equal(r.unwrap_method, 'x-original-from')
})
