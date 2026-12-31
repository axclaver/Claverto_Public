-- schema.sql
-- Canonical table definitions for Claverto.
-- Applied automatically by src/db.js on startup via db.exec().
-- To change the schema: edit this file and restart; never hand-edit the DB.

CREATE TABLE IF NOT EXISTS clients (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    alias_email    TEXT    NOT NULL UNIQUE,
    client_domain  TEXT    NOT NULL,
    client_email   TEXT,
    client_name    TEXT    NOT NULL,
    active         INTEGER NOT NULL DEFAULT 1,
    created_at     TEXT    NOT NULL
                     DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS stoplist (
    domain   TEXT PRIMARY KEY,
    reason   TEXT,
    added_at TEXT NOT NULL
                DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at  TEXT NOT NULL,
    finished_at TEXT,
    fetched     INTEGER DEFAULT 0,
    filtered    INTEGER DEFAULT 0,
    scored      INTEGER DEFAULT 0,
    errors      INTEGER DEFAULT 0,
    total_cost  REAL    DEFAULT 0
);

-- stage enum:
--   new            freshly fetched, not yet unwrapped
--   unknown_client alias matched no client row
--   unwrap_failed  real sender could not be recovered
--   self_forward   client forwarded their own reply — skip
--   ready          unwrapped OK, waiting for pre-filter
--   filtered       dropped by Module 2 pre-filter (no LLM call)
--   scored         Module 3 LLM scoring complete
--   parse_error    mailparser / unwrap threw an exception
--   error          any other unrecoverable pipeline error
CREATE TABLE IF NOT EXISTS emails (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,

    -- Module 1 — IMAP reader
    message_id            TEXT NOT NULL UNIQUE,
    envelope_from         TEXT,
    envelope_from_domain  TEXT,
    delivered_to          TEXT,
    subject               TEXT,
    body_text             TEXT,
    received_at           TEXT,
    raw_headers           TEXT,
    fetched_at            TEXT NOT NULL
                            DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),

    -- Module 1.5 — forward unwrapper
    client_id             INTEGER REFERENCES clients(id),
    stage                 TEXT NOT NULL DEFAULT 'new',
    real_from_address     TEXT,
    real_from_domain      TEXT,
    unwrap_method         TEXT,
    real_subject          TEXT,
    body_clean            TEXT,
    body_unwrap_confident INTEGER NOT NULL DEFAULT 1,
    original_message_id   TEXT,
    unwrapped_at          TEXT,

    -- Module 2 — pre-filter
    filter_reason         TEXT,

    -- Module 3 — LLM scoring
    score                 INTEGER,
    intent                TEXT,
    reason                TEXT,
    signals               TEXT,
    suggested_reply       TEXT,
    model                 TEXT,
    tokens_in             INTEGER,
    tokens_out            INTEGER,
    cost_usd              REAL,
    scored_at             TEXT,

    -- Module 5 — output
    output_at             TEXT,
    outboxed_at           TEXT
);

CREATE INDEX IF NOT EXISTS idx_emails_stage
    ON emails (stage);

CREATE INDEX IF NOT EXISTS idx_emails_original_message_id
    ON emails (original_message_id)
    WHERE original_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_clients_alias
    ON clients (alias_email);
