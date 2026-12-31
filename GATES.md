# Gates

## Module 1 — IMAP reader

| Gate | Requirement | How to prove | Status |
| --- | --- | --- | --- |
| M1-G1 | `npm start` on an empty DB creates data/claverto.db containing clients, stoplist, runs, emails | delete data/, run `npm start`, print `SELECT name FROM sqlite_master WHERE type='table'` | PASS 2026-10-19 (dummy .env + local mock IMAP server) |
| M1-G2 | IMAP_HOST missing from .env → one clear error line naming IMAP_HOST, exit code 1, no stack trace | run with IMAP_HOST removed, show stdout/stderr and `echo $?` | PASS 2026-10-19 (dummy .env) |
| M1-G3 | Two consecutive runs insert zero duplicate rows | run `npm start` twice, print `SELECT COUNT(*) FROM emails` after each | PASS 2026-10-19 (live mailbox: run 1 fetched=18 inserted=18, run 2 fetched=18 inserted=0; count 18 → 18) |
| M1-G4 | Fetched messages remain UNSEEN in the mailbox after a run | PEEK check line printed by the run shows 0 marked \Seen; confirm in the mail client | PASS 2026-10-19 (live mailbox: seen_after=0 on both runs; mock wire log showed `EXAMINE INBOX` + `UID FETCH ... (UID BODY.PEEK[])`) |
| M1-G5 | A runs row exists with started_at, finished_at and fetched set | `SELECT id, started_at, finished_at, fetched, errors FROM runs` | PASS 2026-10-19 (live mailbox: runs 1 and 2 have started_at, finished_at, fetched=18, errors=0) |

## Module 1.5 — Forward unwrapper

Proven by `npm test` (test/test-unwrap.js against test/fixtures/*.eml, in-memory SQLite, no mailbox).

| Gate | Requirement | How to prove | Status |
| --- | --- | --- | --- |
| M15-G1 | Gmail forward → real sender recovered, stage='ready' | fixture gmail-forward.eml | PASS 2026-10-19 (fixtures only: tom@prospect.io, method=body, stage=ready) |
| M15-G2 | Outlook forward → real sender recovered, stage='ready' | fixture outlook-forward.eml | PASS 2026-10-19 (fixtures only: maria.buyer@buyerco.com, method=body, stage=ready) |
| M15-G3 | Apple Mail forward → real sender recovered, stage='ready' | fixture apple-forward.eml | PASS 2026-10-19 (fixtures only: ken@leadcorp.co.uk, method=body, stage=ready) |
| M15-G4 | 3-deep chain → the ORIGINAL (deepest) sender wins | fixture chain-3deep.eml | PASS 2026-10-19 (fixtures only: dave@origin.com, not bob@middle.org / carol@relay.net) |
| M15-G5 | plain, not forwarded, alias matches → stage='unwrap_failed', never the client's own address as real_from | fixture plain-not-forwarded.eml | PASS 2026-10-19 (fixtures only: stage=unwrap_failed, real_from_address=NULL, client_id=1) |
| M15-G6 | self-forward → stage='self_forward' | fixture self-forward.eml | PASS 2026-10-19 (fixtures only: bob@acme.com → stage=self_forward) |
| M15-G7 | unknown alias → stage='unknown_client', client_id NULL | fixture unknown-alias.eml | PASS 2026-10-19 (fixtures only: stage=unknown_client, client_id=NULL) |
| M15-G8 | rerun is idempotent: processing twice changes no row and creates no duplicates | all fixtures, unwrapNew() twice, row snapshot deep-equal | PASS 2026-10-19 (fixtures only: 12 rows, 2nd run processed=0, snapshot deep-equal, 0 rows stage=new) |
| M15-G9 | X-Forwarded-For header AND body block with different senders → header wins, unwrap_method=x-forwarded-for, body_unwrap_confident=1 | fixture priority-xff-vs-body.eml | PASS 2026-10-19 (fixtures only: hana@header-wins.example, body had bodo@body-loses.example) |
| M15-G10 | X-Original-From AND body block, no X-Forwarded-For, Reply-To on own domain → unwrap_method=x-original-from | fixture priority-xoriginal-vs-body.eml | PASS 2026-10-19 (fixtures only: oskar@original-wins.example, body had bea@body-loses.example) |

## Module 2 — Pre-filter (no LLM)

Proven by `npm test` (test/test-prefilter.js against test/fixtures/pf-*.eml, in-memory SQLite, stoplist.txt from repo root, no mailbox).

| Gate | Requirement | How to prove | Status |
| --- | --- | --- | --- |
| M2-G1 | mail from a stoplist domain → filtered, filter_reason='stoplist_domain' | fixture pf-stoplist.eml (linkedin.com) | PASS 2026-10-19 (fixtures only: linkedin.com → filtered/stoplist_domain; stoplist seeded with 14 domains) |
| M2-G2 | noreply@ sender → filtered, filter_reason='noreply_sender' | fixture pf-noreply.eml | PASS 2026-10-19 (fixtures only: noreply@shop-orders.example → filtered/noreply_sender) |
| M2-G3 | List-Unsubscribe header → filtered, filter_reason='automated_header' | fixture pf-list-unsubscribe.eml | PASS 2026-10-19 (fixtures only: List-Unsubscribe → filtered/automated_header) |
| M2-G4 | 20-character body → filtered, filter_reason='body_too_short' | fixture pf-short-body.eml | PASS 2026-10-19 (fixtures only: body_len=20 → filtered/body_too_short) |
| M2-G5 | long human body, no buying signal, no question mark → filtered, filter_reason='no_contact_signal' | fixture pf-no-signal.eml | PASS 2026-10-19 (fixtures only: body_len=207, no signal → filtered/no_contact_signal) |
| M2-G6 | genuine lead → stays stage='ready', filter_reason NULL | fixture pf-lead.eml | PASS 2026-10-19 (fixtures only: lead@buyer.example stays ready, filter_reason NULL) |
| M2-G7 | unknown_client / unwrap_failed / self_forward rows are never touched | existing fixtures + snapshot deep-equal | PASS 2026-10-19 (fixtures only: processed=1, three non-ready rows deep-equal before/after) |
| M2-G8 | rerun is idempotent | all pf-* fixtures, prefilterReady() twice, loadStoplist() twice | PASS 2026-10-19 (fixtures only: run 1 filtered=5 passed=1, run 2 processed=1 filtered=0; loadStoplist again → 0, count 14) |

## Module 3 — LLM scoring

Proven by `npm test` (test/test-score.js with an injected stub fetch — zero network calls, zero credits).

| Gate | Requirement | How to prove | Status |
| --- | --- | --- | --- |
| M3-G1 | valid response → stage='scored', score/reason/intent written | stub returns {score:82,…} | PASS 2026-10-19 (stubbed API, zero network calls, zero credits: stage=scored score=82 intent=lead model=stub-model, 1 call) |
| M3-G2 | malformed JSON → stage='score_error', score stays NULL | stub content '{not json' | PASS 2026-10-19 (stubbed API, zero network calls, zero credits: stage=score_error, score/reason/intent/scored_at all NULL) |
| M3-G3 | score=150 → stage='score_error', nothing written | stub returns score 150 | PASS 2026-10-19 (stubbed API, zero network calls, zero credits: score=150 → stage=score_error, nothing written) |
| M3-G4 | intent='banana' → stage='score_error' | stub returns unknown intent | PASS 2026-10-19 (stubbed API, zero network calls, zero credits: intent=banana → stage=score_error, nothing written) |
| M3-G5 | HTTP 429 twice then success → scored, exactly 3 calls | stub [429,429,200] | PASS 2026-10-19 (stubbed API, zero network calls, zero credits: 429,429,200 → scored, exactly 3 calls) |
| M3-G6 | HTTP 400 → no retry, exactly 1 call, stage='score_error' | stub [400] | PASS 2026-10-19 (stubbed API, zero network calls, zero credits: 400 → exactly 1 call, stage=score_error) |
| M3-G7 | cap: 5 eligible rows, SCORING_MAX_PER_RUN=2 → exactly 2 calls, 3 rows left ready with score NULL | maxPerRun 2 | PASS 2026-10-19 (stubbed API, zero network calls, zero credits: maxPerRun=2 → 2 calls, scored=2, skipped_by_cap=3, 3 rows still ready/score NULL) |
| M3-G8 | rerun scores nothing: already-scored rows trigger 0 calls | scoreReady twice | PASS 2026-10-19 (stubbed API, zero network calls, zero credits: 2nd run calls=0 eligible=0, rows deep-equal; ready row with existing score also untouched) |
| M3-G9 | 5000-char body_clean → payload body truncated to 2000 chars; no headers/source sent | inspect stub payload | PASS 2026-10-19 (stubbed API, zero network calls, zero credits: body_len=2000, payload keys from_address/from_domain/subject/body only, header sentinel not sent) |
| M3-G10 | stage='filtered' and 'unknown_client' rows trigger 0 calls | non-ready rows only | PASS 2026-10-19 (stubbed API, zero network calls, zero credits: filtered/unknown_client/unwrap_failed/self_forward/new → 0 calls, stages unchanged) |

## Module 2.5 — Clients on public email providers

Proven by `npm test` (test/test-unwrap-client.js, in-memory SQLite). Migration proven idempotent by running the `pragma table_info` + `ALTER TABLE` block twice on a DB created from the pre-2.5 schema.

| Gate | Requirement | How to prove | Status |
| --- | --- | --- | --- |
| M2.5-G1 | client_email set, sender equals it (case-insensitive, trimmed) → self_forward | client_email 'Studio.Owner@gmail.com ', sender studio.owner@gmail.com | PASS 2026-10-19 (stage=self_forward, client_id=1) |
| M2.5-G2 | client_email set, sender is a different gmail address → ready | sender prospect.person@gmail.com | PASS 2026-10-19 (stage=ready) |
| M2.5-G3 | client_email NULL, custom client_domain, sender on that domain → self_forward | acme.com / bob@acme.com; lead@buyer.example stays ready | PASS 2026-10-19 |
| M2.5-G4 | client_domain gmail.com, client_email NULL → never self_forward by domain | random.sender@gmail.com → ready; all 10 PUBLIC_PROVIDERS checked | PASS 2026-10-19 |
| M2.5-G5 | client_email set, Reply-To equals it (case-insensitive) → Reply-To ignored, From used | Reply-To Studio.Owner@gmail.com skipped; sender prospect.person@gmail.com, method body, stage ready | PASS 2026-10-19 |
| M2.5-G6 | client_domain gmail.com, client_email NULL, Reply-To on gmail.com → Reply-To used as sender | sender someone@gmail.com, method reply-to, stage ready | PASS 2026-10-19 |

## Module 5 — Outbox digest for scored leads

Proved by `npm test` (test/test-outbox.js, in-memory SQLite, temp file in os.tmpdir()). Migration `emails.outboxed_at` proven idempotent via the `pragma table_info` + `ALTER TABLE` block in src/db.js.

| Gate | Requirement | How to prove | Status |
| --- | --- | --- | --- |
| M5-G1 | scored row above threshold → written, outboxed_at set | score 80, threshold 60 | PASS 2026-10-19 |
| M5-G2 | second run → written=0, file unchanged | same DB, same file | PASS 2026-10-19 |
| M5-G3 | row below threshold → not written | score 40 | PASS 2026-10-19 |
| M5-G4 | unscored row → not written | stage ready, score NULL; stage ready with score 90 | PASS 2026-10-19 |
| M5-G5 | file content contains score, intent, reason, sender, subject | score 75 / buy / asks for a quote / lead@buyer.example / Pricing request; body truncated to 500 chars | PASS 2026-10-19 |
