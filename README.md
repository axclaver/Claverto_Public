# Claverto — lead scoring for small-business inboxes

Claverto reads a small firm's incoming email, separates real client inquiries
from newsletters, vendor spam and automated noise, scores what is left and
surfaces the messages worth answering.

The problem: at a 5-30 person law practice, contractor or agency, a real
inquiry lands in a shared inbox on a Saturday night, gets buried under
marketing mail, and the client hires the next firm on Google.

**This repository is a public subset.** It contains the parsing and filtering
layer with its full test suite. The IMAP ingestion, LLM scoring and delivery
modules are kept private.

## Pipeline

1. **IMAP ingestion** — polls the mailbox clients auto-forward to *(private)*
2. **Unwrapping and dedup** (`unwrap.js`) — recovers the original sender and body
   from forwarded mail, detects self-forwards, drops duplicates
3. **Rule prefilter** (`prefilter.js`) — sender rules, stoplist, phone and intent
   regex; obvious junk never reaches the model
4. **LLM scoring** — structured output, one call per surviving message *(private)*
5. **Output** — scored leads delivered back to the client *(private)*

State lives in SQLite (WAL mode, `schema.sql` applied at startup). Every message
carries an explicit stage enum, so a failed run can be resumed without
reprocessing or losing mail.

## Engineering decisions

| Decision | Why |
|---|---|
| Client auto-forwarding, not Gmail OAuth | Restricted scopes require Google verification — weeks of process for a product with no paying users. Revisit once revenue exists. |
| Cheap classification-class model (`gpt-5-nano`) over a flagship | Classification is not a reasoning task. ~$0.07 per 1000 emails; unit economics decide whether the product can exist. |
| Explicit model, not an auto-router | Predictable cost and predictable behaviour over time. |
| Rule prefilter before any LLM call | The cheapest call is the one never made. |
| Full-address comparison for public-provider clients | Clients on gmail.com or outlook.com cannot be identified by domain. Designed as a separate module rather than patched into the existing check. |
| `better-sqlite3` pinned at ^12 | v11 ships no prebuilt binary for Node 24; the lockfile pins the whole tree. |

## Verification

Every module has written acceptance gates in [GATES.md](GATES.md) that must pass
before it counts as done. Gates requiring a live mailbox are run locally; the
rest run from fixtures.

Tests use the built-in `node:test` runner — no framework, no mocking library.
The 18 fixtures in `test/fixtures/` are real forwarded messages from Gmail,
Outlook and Apple Mail, plus three-deep forward chains and self-forwards.

```bash
npm install
npm test 
```
## Security

No credentials are in this repository or its history. .env.example lists the
required variables; the real .env never leaves the author's machine, and the
coding agent used to build this project only ever saw a dummy one.
