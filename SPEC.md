# clAInt — spec

An AI email client that is the opposite of overwhelming. The AI layer does the sorting and puts the
work you actually need to do in front of you as a queue. Everything else stays out of the way.

## Problems we're solving

- **Search misses emails you know exist.** Losing an email hurts trust more than getting too many.
- **Real email goes to spam.**
- **Bulk cleanup is tedious.** There's no good way to delete thousands of emails, and Gmail's labels
  confuse people who think in folders.
- **Too much email, mostly from brands.** Most of it comes from legitimate companies, not spammers.
- **Unsubscribing is a chore.**
- **Losing control.** Forced AI and auto-sorting with no clean way to opt out.

## Product principles

1. **The queue is the home screen.** It shows only things that need you, in the right order.
2. **Brand mail never enters the queue.** It goes to a separate area with bulk actions.
3. **Every AI decision is visible, explained and reversible.**
4. **Every AI feature has its own on/off switch.**
5. **The AI never deletes anything on its own.**
6. **Spam rescue:** real mail the provider put in spam gets surfaced.

## Core concepts

The code uses these words, each for one thing only:

- **User:** a person using clAInt (`users` table). Never called "account".
- **Account:** one connected email address at a provider, e.g. alex@gmail.com (`accounts` table):
  whose it is, which provider, how to connect, whether it's active. A user can connect any number
  of accounts of any provider (e.g. 3 Gmail + 2 Outlook). All accounts share one queue and one
  memory.
- **Provider / adapter:** Gmail, Outlook or the fake / our code that talks to one (see "Provider
  adapters").
- **Sync state:** where syncing one account stands (`syncStates` table, one row per account): its
  cursor, version and any unfinished full sync. Changes with every page; the account doesn't.
- **Cursor:** the provider's bookmark for "changes since here". **Page:** one batch of changes from
  one `listChanges` call. **Full sync:** downloading everything again, from no cursor.
- **Message / Thread:** what the provider gives us, normalized (see "Mailbox model").
- **Matter:** an AI-built group of related messages that can span threads, senders, accounts and
  weeks ("Lease renewal", "Insurance claim #4471"). A matter has:
  - **state:** `needs_you` → `agent_working` → `waiting_on_others` → `settled`
    (like a T3 Code thread's status dot)
  - **fact timeline:** facts extracted from messages, each linked to its source message.
    A newer fact can replace an older one ("meeting moved to Thu" replaces "Tue").
    When the AI isn't confident which is right, it shows the conflict instead of picking.
  - **dependencies** on other matters, which set the logical order
- **Queue:** the next action of each matter in `needs_you`, ordered by deadline, then dependencies,
  then importance. It learns from what you open and settle first.
- **Brand area:** newsletters, receipts and notifications, with bulk actions: unsubscribe,
  delete everything from a sender, keep only the last N.

## Mailbox model (labels vs folders)

Gmail uses many labels per message; Outlook uses one folder per message plus categories.
We use our own model, and **each adapter maps provider data into it**. The rest of the app never
sees provider concepts.

Each message has:

- **location**: exactly one of `inbox | archive | sent | drafts | spam | trash`.
  System state, synced both ways. "archive" means "kept, not in the inbox".
- **tags**: our own tags only, created by the AI or the user (`source: ai | user`), stored only in
  our database. The UI shows them as folders, but a message can be in more than one. Users can
  create, rename and delete them.
- **flags**: `read`, `starred` (Gmail star / Outlook flag).
- **hints**: optional provider signals, normalized (`promotional`, `bulk`, `providerImportant`,
  `providerSpam`). Triage may use them as input. Nothing depends on them.

**Provider labels, folders and categories are never synced.** The adapter passes their names along
with each message (`providerTagNames`) as a hint for triage ("the user filed this under Receipts"),
used in memory and never stored. Trade-off: our tags don't appear in Gmail's or Outlook's own apps.
Location still syncs both ways, so mail a provider filter moved out of the inbox stays out of ours.

Location mapping lives in the adapter:

| Ours              | Gmail                                    | Outlook                           |
| ----------------- | ---------------------------------------- | --------------------------------- |
| `inbox`           | has `INBOX`                              | in Inbox folder                   |
| `archive`         | no `INBOX`/`SPAM`/`TRASH`/`SENT`/`DRAFT` | in Archive or any custom folder   |
| `sent` / `drafts` | `SENT` / `DRAFT`                         | Sent Items / Drafts folder        |
| `spam` / `trash`  | `SPAM` / `TRASH`                         | Junk Email / Deleted Items folder |
| `starred`         | `STARRED`                                | flagged                           |
| (hint only)       | user labels                              | custom folders, categories        |

If a provider puts one message in several of our locations (e.g. Gmail `INBOX` + `SENT` when you
email yourself), the adapter picks by precedence: `trash > spam > drafts > inbox > sent > archive`.

IDs: the app uses our own IDs. Provider IDs, thread IDs (Gmail `threadId`, Outlook
`conversationId`) and sync cursors live only inside the adapter's data.

The same email can reach two of a user's accounts (e.g. cc'd to work and personal). We detect
duplicates by the `Message-ID` header and keep one copy per matter.

## Provider adapters

Each provider is one adapter that implements the `MailProvider` contract. Adding a provider means
writing an adapter, nothing else. Roughly:

- `listChanges(cursor)` → changes since `cursor`, plus the next cursor
- `getMessage(id)`, `getBody(id)`
- `search(query)` → the provider's own search
- `apply(action)` → move location, set flags
- `send(draft)`
- `onPush(payload)` → "account X may have changes" (Gmail Pub/Sub, Graph webhooks, …)

Adapters, in order: **fake** (sample mailbox file, used for development and tests),
**Gmail**, **Outlook**. IMAP later.

The contract lives in `packages/providers/src/types.ts`. Adding a provider means adding it to
`PROVIDERS` in `packages/core` and its adapter to the registry (`packages/providers/src/index.ts`);
the registry won't compile until both exist. Every adapter must pass the shared contract tests
(`packages/providers/src/contract.ts`).

Adapters are black boxes: each `packages/providers/src/<name>/` folder is a boundary (see
"Code layout").

Each adapter's sync cursor is its own shape (Gmail: a history id, Outlook: a delta link per
folder), stored as opaque JSON. The app saves it and hands it back; only the adapter reads it.

Adapters get what they need from the backend through `adapterFor(provider, account, env)`. The fake
has no servers of its own and Convex keeps nothing in memory between function runs, so `env` gives
it a `FakeMailboxStore` to keep its mailboxes in (in Convex: the dev-only `devFakeMailboxes` table).
The fake itself never imports Convex.

## Sync

`apps/backend/convex/sync.ts`, following the rules in `packages/core/src/sync.ts`. Per account, an
action loops: read the cursor → `listChanges` → save the page. Each page's changes and the next cursor are saved in **one mutation**, so they can't
get out of step: if anything fails, neither is saved and the same page is read again.

- **Two syncs at once** (a push and a timer): `syncStates.version` goes up with every save, and a
  save only happens if it's still the value that sync read. The other sync stops.
- **Full sync** (a new account, or `CursorExpiredError`: Gmail forgets history after about a week):
  download the last 90 days again. The download says what exists, not what was deleted meanwhile,
  so each message it sees is stamped with the full sync's start time, and at the end messages in
  the window without the stamp are deleted ("mark and sweep"). Messages that still exist keep their
  row, so our tags, index cards and matters stay attached.
- Convex has no foreign keys: deleting a message also deletes its tags and index card
  (`apps/backend/convex/lib/messages.ts`).
- Subject, snippet and provider tag names aren't stored. Triage will read them in memory.
- For now syncs are started by dev commands (`apps/backend/convex/dev/fakeProvider.ts`). Push notifications and a
  timer come with the Gmail adapter.

## Data: what lives where

Gmail/Outlook stay the source of truth for mail. Our backend (Convex) is the source of truth for
our state.

**Backend stores:**

- users, accounts, OAuth tokens (encrypted)
- per-message reference: our ID, provider IDs, thread, sender, recipients, date, location, tags,
  flags, sync cursors
- **index cards** (encrypted per user): subject, one-to-two-line summary, extracted identifiers
  (order/tracking numbers, amounts, names, places, dates), keywords, embedding
- matters, fact timelines, queue items, states
- user memory, preferences, AI feature switches
- action log (for undo)

**Backend does not store** email bodies. They're fetched from the provider when needed, processed
in memory, and discarded.

**Client** (web first):

- **Live data:** subscribes to Convex queries ("my queue", "messages in this tag"). When anything a
  query depends on changes, Convex re-runs it and pushes the new result. No hand-written sync.
- **Read-only offline copy:** the client also saves what it receives (queue, message lists) and
  email bodies into a local SQLite database (WebAssembly, saved in the browser's private file
  storage, running in a web worker). Offline, the app shows that copy and disables actions.
  Writing while offline (archive on a plane, sync later) is out of scope: it needs conflict
  resolution between offline edits and the server.
- **Body cache:** opening an email shows the cached body straight away and refetches in the
  background, updating the UI if anything changed. The queue predicts what you'll open next, so
  bodies for the top items are prefetched.

## AI pipeline

Two kinds of model, both through OpenRouter:

- **Jev** (TypeSafe's "System One" decision model, OpenRouter Decisions API). Fast and cheap, returns
  typed answers with calibrated probabilities, no text. Handles most of the volume:
  - brand / person / notification? needs a reply? urgency? rescue from spam?
  - which existing matter does this belong to? (pick from candidates pre-filtered by embedding)
  - does this message replace an earlier fact?
  - search ranking: does this result match what the user is looking for?
- **LLMs**, only when needed: extracting facts, matter summaries and titles, resolving conflicts
  Jev isn't sure about, drafting replies, the chat agent, explaining a decision on request.

**Low confidence escalates:** a low-confidence Jev answer goes to an LLM, or to the user as a quick
question in the queue. Calls carrying email content use OpenRouter providers that keep no copy of
the data.

**Orchestration:** event-driven, not a long-running agent. New mail → Jev triage → (if needed) an
LLM matter agent with the matter record plus user memory. Workers are stateless (Convex actions and
mutations, scheduled with Convex's scheduler and the Workpool component for retries and throttling)
and load the user's data each run. Convex runs every mutation as an isolated transaction and retries
on conflict, so two emails arriving together can't create duplicate matters.

**Memory:**

- **Per subject:** the matter record itself (fact timeline + summary).
- **Per user:** notes learned from chat and corrections ("LinkedIn never matters", "Dave is my
  landlord, always urgent"). Visible and editable on a "what the AI knows about me" page.
- **Corrections:** every re-sort is logged and fed into future decisions.

The **chat agent** is an LLM with tools: search, read matters, write user memory. Its memory writes
are shown to the user.

## Search

Three sources in parallel; results stream in as they arrive:

1. **Client SQLite:** instant, covers cached mail.
2. **Backend:** exact-word search over index cards and identifiers (catches "#A-4471") using a
   Convex search index, plus embedding search for meaning using a Convex vector index.
3. **Provider search** through the adapter: the long tail we never stored.

Results are deduplicated by message, then the top ~20 are ranked by Jev ("is this the one?").

Index cards are encrypted, so the database can't search their text directly. Instead each normalized
word is stored as a keyed hash (a "blind index"), which allows exact-word matches without the
database seeing the word. Fuzzy and prefix matching come from embeddings and the client's local
search. Embeddings are stored unencrypted (they must be, to be searchable).

## Stack

- TypeScript end to end. Bun as package manager and test runner (Vitest for Convex functions,
  via `convex-test`). Monorepo with workspaces.
- **Convex** as backend: database, functions, scheduler, reactive queries, text and vector search,
  HTTP endpoints (provider webhooks, OAuth callbacks). Runs locally for development.
- React web client (later step)

## Code layout

```
packages/core       domain types and the real logic (queue ordering, conflict resolution, ...)
packages/providers  the MailProvider contract and one folder per adapter
apps/backend        Convex: the tables and the functions. A thin layer: load data, ask core, save.
                    Every database call names its table: ctx.db.get("accounts", id).
  convex/*.ts         routes: every exported query, mutation or action is one, called by
                      file:export (sync:savePage)
  convex/dev/         dev-only routes (the fake provider's storage and commands)
  convex/lib/         plain helpers, never routes (lint-enforced)
apps/web            the client (later)
```

Dependency direction: `core <- providers <- backend <- web`. Core imports nothing of ours, providers
import only core, only the backend touches the database, and the web app talks to the backend
through Convex's generated API. Keeping the real logic out of Convex means leaving Convex later
would mean rewriting the thin layer, not the logic.

Enforced three ways:

- **Packages** expose only their `index.ts` (`exports` in each `package.json`), so deep imports like
  `@claint/providers/src/fake/sample` don't compile.
- **Boundary folders** inside a package (each adapter in `packages/providers/src/*`) may only be
  imported through their `index.ts`. Lint rule: `eslint-rules/module-boundaries.js`. Adding a
  boundary is one line in `eslint.config.js`.
- **Direction** between packages: `no-restricted-imports` in `eslint.config.js`.

Ordinary folders (inside `apps/backend/convex`, inside the web app) don't get the rule.

## Build order

0. Spec + project setup
1. Database schema (moved from Postgres to Convex)
2. Adapter contract + fake adapter
3. Sync engine (against the fake adapter)
4. Gmail adapter ← next
5. Triage with Jev
6. Matters and the queue
7. Web client with read-only offline copy
8. Search
9. Outlook adapter (proves the contract is provider-neutral)

## Later

- **Orchestrator tools:** web search (OpenRouter has it built in) and eventually a sandbox/VM.
  Email content is written by strangers and can contain prompt injection, so: the sandbox gets no
  credentials, and anything that sends data out (sending email, calling a URL) needs the user's
  approval.

## Known costs and risks

- Gmail's read/modify scopes are "restricted": past 100 users we need a paid security
  assessment (CASA). Microsoft's publisher verification is lighter.
- OpenRouter's Decisions API (Jev) is alpha. We wrap it so changes stay in one place.
- Convex lock-in: mitigated by keeping logic in `packages/core` (see "Code layout") and by Convex
  being open source and self-hostable.
- Convex cost: rough estimate $0.30-1 per active user per month, driven by action time spent
  waiting on AI/provider calls (batch them) and embedding storage (keep embeddings small). To be
  measured once sync and triage run.
- Index cards and embeddings aren't zero information. The privacy claim is "we don't keep your
  emails, we keep the AI's notes about them, encrypted".
