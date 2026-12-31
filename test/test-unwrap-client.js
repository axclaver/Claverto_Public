import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { unwrapNew, isSelfForward, PUBLIC_PROVIDERS } from '../src/unwrap.js'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

function makeDb(client) {
  const db = new Database(':memory:')
  db.exec(fs.readFileSync(path.join(root, 'schema.sql'), 'utf8'))
  db.prepare('INSERT INTO clients (alias_email, client_domain, client_email, client_name) VALUES (?, ?, ?, ?)').run(
    client.alias_email, client.client_domain, client.client_email ?? null, 'Test Client'
  )
  return db
}

let seq = 0
function insertForward(db, alias, sender) {
  seq++
  const body = `FYI\n\n---------- Forwarded message ---------\nFrom: Someone <${sender}>\nDate: Mon, 19 Oct 2026 10:00:00 +0000\nSubject: Hello\nTo: ${alias}\n\nHi, what is your pricing for a 3-month project?\nThanks`
  return db.prepare(`INSERT INTO emails (message_id, envelope_from, envelope_from_domain, delivered_to, subject, body_text, raw_headers, stage)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'new')`).run(`<m25-${seq}@claverto.local>`, 'fwd@x.example', 'x.example', alias, 'Fwd: Hello', body, 'Subject: Fwd: Hello').lastInsertRowid
}

const row = (db, id) => db.prepare('SELECT * FROM emails WHERE id = ?').get(id)
const gate = (code, msg) => console.log(`${code} PASS — ${msg}`)

test('M2.5-G1 client_email set, sender equals it -> self_forward', () => {
  const db = makeDb({ alias_email: 'studio@claverto.com', client_domain: 'gmail.com', client_email: 'Studio.Owner@gmail.com ' })
  const id = insertForward(db, 'studio@claverto.com', 'studio.owner@gmail.com')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.client_id, 1)
  assert.equal(r.stage, 'self_forward')
  gate('M2.5-G1', `client_email=Studio.Owner@gmail.com sender=${r.real_from_address} stage=${r.stage} client_id=${r.client_id}`)
})

test('M2.5-G2 client_email set, sender is a different gmail address -> ready', () => {
  const db = makeDb({ alias_email: 'studio@claverto.com', client_domain: 'gmail.com', client_email: 'studio.owner@gmail.com' })
  const id = insertForward(db, 'studio@claverto.com', 'prospect.person@gmail.com')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.client_id, 1)
  assert.equal(r.stage, 'ready')
  assert.equal(r.real_from_domain, 'gmail.com')
  gate('M2.5-G2', `client_email=studio.owner@gmail.com sender=${r.real_from_address} stage=${r.stage}`)
})

test('M2.5-G3 client_email null, custom client_domain, sender on that domain -> self_forward', () => {
  const db = makeDb({ alias_email: 'acme@claverto.com', client_domain: 'acme.com', client_email: null })
  const id = insertForward(db, 'acme@claverto.com', 'bob@acme.com')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.stage, 'self_forward')
  const id2 = insertForward(db, 'acme@claverto.com', 'lead@buyer.example')
  unwrapNew(db)
  assert.equal(row(db, id2).stage, 'ready')
  gate('M2.5-G3', `client_domain=acme.com sender=bob@acme.com stage=${r.stage}; lead@buyer.example stage=${row(db, id2).stage}`)
})

test('M2.5-G4 client_domain gmail.com and client_email null -> never self_forward', () => {
  const db = makeDb({ alias_email: 'studio@claverto.com', client_domain: 'gmail.com', client_email: null })
  const id = insertForward(db, 'studio@claverto.com', 'random.sender@gmail.com')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.client_id, 1)
  assert.equal(r.stage, 'ready')
  for (const p of PUBLIC_PROVIDERS) {
    assert.equal(isSelfForward(`someone@${p}`, p, { alias_email: 'studio@claverto.com', client_domain: p, client_email: null }), false)
  }
  assert.equal(isSelfForward('studio@claverto.com', 'claverto.com', { alias_email: 'studio@claverto.com', client_domain: 'gmail.com', client_email: null }), true)
  gate('M2.5-G4', `client_domain=gmail.com sender=${r.real_from_address} stage=${r.stage}; all ${PUBLIC_PROVIDERS.size} public providers never match by domain`)
})

function insertForwardWithReplyTo(db, alias, sender, replyTo) {
  seq++
  const body = `FYI\n\n---------- Forwarded message ---------\nFrom: Someone <${sender}>\nDate: Mon, 19 Oct 2026 10:00:00 +0000\nSubject: Hello\nTo: ${alias}\n\nHi, what is your pricing for a 3-month project?\nThanks`
  return db.prepare(`INSERT INTO emails (message_id, envelope_from, envelope_from_domain, delivered_to, subject, body_text, raw_headers, stage)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'new')`).run(`<m25-${seq}@claverto.local>`, 'fwd@x.example', 'x.example', alias, 'Fwd: Hello', body, `Subject: Fwd: Hello\nReply-To: <${replyTo}>`).lastInsertRowid
}

test('M2.5-G5 client_email set, Reply-To equals it -> Reply-To ignored, From used', () => {
  const db = makeDb({ alias_email: 'studio@claverto.com', client_domain: 'gmail.com', client_email: 'studio.owner@gmail.com' })
  const id = insertForwardWithReplyTo(db, 'studio@claverto.com', 'prospect.person@gmail.com', 'Studio.Owner@gmail.com')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.real_from_address, 'prospect.person@gmail.com')
  assert.notEqual(r.unwrap_method, 'reply-to')
  assert.equal(r.stage, 'ready')
  gate('M2.5-G5', `client_email=studio.owner@gmail.com Reply-To=Studio.Owner@gmail.com -> sender=${r.real_from_address} method=${r.unwrap_method} stage=${r.stage}`)
})

test('M2.5-G6 client_domain gmail.com, client_email null, Reply-To on gmail.com -> Reply-To used', () => {
  const db = makeDb({ alias_email: 'studio@claverto.com', client_domain: 'gmail.com', client_email: null })
  const id = insertForwardWithReplyTo(db, 'studio@claverto.com', 'other@buyer.example', 'someone@gmail.com')
  unwrapNew(db)
  const r = row(db, id)
  assert.equal(r.real_from_address, 'someone@gmail.com')
  assert.equal(r.unwrap_method, 'reply-to')
  assert.equal(r.stage, 'ready')
  gate('M2.5-G6', `client_domain=gmail.com client_email=null Reply-To=someone@gmail.com -> sender=${r.real_from_address} method=${r.unwrap_method} stage=${r.stage}`)
})
