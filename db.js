import { fileURLToPath } from 'url'
import path from 'path'
import fs from 'fs'
import Database from 'better-sqlite3'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

fs.mkdirSync(path.join(root, 'data'), { recursive: true })

const db = new Database(path.join(root, 'data', 'claverto.db'))

db.pragma('journal_mode = WAL')
db.exec(fs.readFileSync(path.join(root, 'schema.sql'), 'utf8'))

const clientCols = db.pragma('table_info(clients)').map(c => c.name)
if (!clientCols.includes('client_email')) {
  db.exec('ALTER TABLE clients ADD COLUMN client_email TEXT')
}

const emailCols = db.pragma('table_info(emails)').map(c => c.name)
if (!emailCols.includes('outboxed_at')) {
  db.exec('ALTER TABLE emails ADD COLUMN outboxed_at TEXT')
}

export default db
