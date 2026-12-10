// The sync engine: keeps each account's messages matching what the provider has.
//
// One run of syncAccount loops:
//   1. read the account: where sync left off (its cursor) and its syncVersion
//   2. ask the adapter for the changes since that cursor
//   3. savePage: save the changes AND the new cursor in one transaction
// until the adapter says there's nothing more right now. Because step 3 is one transaction, the
// changes and the cursor can't get out of step: if anything fails, neither is saved, and the next
// run asks for the same changes again.
//
// Two syncs of one account at once (a push and a timer): every save bumps the account's
// syncVersion, and a save only happens if the version is still the one that sync read. The sync
// that fell behind stops.
//
// Full sync: with no cursor (a new account, or the provider has forgotten our old cursor and
// throws CursorExpiredError) we download everything from the last FULL_SYNC_DAYS. That download
// says what exists, not what was deleted while we weren't looking. So every message it brings in
// is stamped with the full sync's start time, and once it's done, messages in that window without
// the stamp are deleted ("mark and sweep").
//
// No Convex here. The database is reached through SyncDb (inside one transaction) and SyncRun
// (one run, each step its own transaction); convex/sync.ts and convex/db.ts provide both.

import { type Change, CursorExpiredError, type MailProvider } from "@claint/providers";
import type { Doc, Id } from "../convex/_generated/dataModel";
import type { SyncedMessage } from "../convex/schema";

const DAY = 24 * 60 * 60 * 1000;
const FULL_SYNC_DAYS = 90;
const PAGE_SIZE = 100;
// After this many pages a run hands over to a fresh run, to stay inside the time limit for one run.
const PAGES_PER_RUN = 50;
const SWEEP_BATCH = 500;

type Account = Doc<"accounts">;
type AccountId = Id<"accounts">;

export type SyncedChange =
  | { type: "upsert"; message: SyncedMessage }
  | { type: "delete"; providerMessageId: string };

// What sync needs from the database. Every call on one SyncDb is part of the same transaction.
export interface SyncDb {
  getAccount(accountId: AccountId): Promise<Account | null>;
  // A field set to undefined is removed.
  updateAccount(
    accountId: AccountId,
    patch: Partial<Pick<Account, "providerCursor" | "syncVersion" | "fullSync" | "lastSyncedAt">>,
  ): Promise<void>;
  // Inserts the message, or overwrites what the provider owns on the existing one. Our own data on
  // it (tags, index card, ...) is kept.
  upsertMessage(account: Account, message: SyncedMessage, seenInFullSync?: number): Promise<void>;
  // Deletes the message and everything attached to it. Does nothing if there's no such message.
  deleteMessage(accountId: AccountId, providerMessageId: string): Promise<void>;
  // The account's messages sent at or after `sentAt`, a batch at a time. Start with cursor null.
  messagesSentSince(
    accountId: AccountId,
    sentAt: number,
    batch: { cursor: string | null; size: number },
  ): Promise<{ messages: Doc<"messages">[]; cursor: string; done: boolean }>;
}

// One sync run's way to the outside world. Each database step is its own transaction.
export interface SyncRun {
  getAccount(): Promise<Account | null>;
  adapter(account: Account): MailProvider;
  startFullSync(syncVersion: number): Promise<void>;
  savePage(syncVersion: number, changes: SyncedChange[], cursor: unknown): Promise<boolean>;
  sweepBatch(startedAt: number, cursor: string | null): Promise<{ done: boolean; cursor: string }>;
  // Carry on in a fresh run.
  continueLater(): Promise<void>;
}

export async function syncAccount(run: SyncRun, pageSize = PAGE_SIZE): Promise<void> {
  for (let pages = 0; pages < PAGES_PER_RUN; pages++) {
    const account = await run.getAccount();
    if (account === null || account.status !== "active") return;
    const { syncVersion, fullSync } = account;

    if (account.providerCursor === undefined && fullSync === undefined) {
      await run.startFullSync(syncVersion);
      continue;
    }

    let page;
    try {
      page = await run.adapter(account).listChanges(account.providerCursor ?? null, {
        pageSize,
        since: fullSync && new Date(fullSync.since),
      });
    } catch (error) {
      if (!(error instanceof CursorExpiredError)) throw error;
      await run.startFullSync(syncVersion);
      continue;
    }

    const saved = await run.savePage(syncVersion, page.changes.map(toSyncedChange), page.cursor);
    // Another sync of this account saved first. It carries on from there; this one stops.
    if (!saved) return;

    if (!page.hasMore) {
      if (fullSync) await sweep(run, fullSync.startedAt);
      return;
    }
  }
  await run.continueLater();
}

// Saves one page of changes and the cursor that comes after it, if no other sync has saved
// anything since this one read the account. Returns whether it saved.
export async function savePage(
  db: SyncDb,
  page: { accountId: AccountId; syncVersion: number; changes: SyncedChange[]; cursor: unknown },
): Promise<boolean> {
  const account = await db.getAccount(page.accountId);
  if (account === null || account.syncVersion !== page.syncVersion) return false;

  for (const change of page.changes) {
    if (change.type === "delete") await db.deleteMessage(account._id, change.providerMessageId);
    else await db.upsertMessage(account, change.message, account.fullSync?.startedAt);
  }

  await db.updateAccount(account._id, {
    providerCursor: page.cursor,
    syncVersion: page.syncVersion + 1,
    lastSyncedAt: Date.now(),
  });
  return true;
}

// Forget the cursor and download everything again.
export async function startFullSync(db: SyncDb, accountId: AccountId, syncVersion: number) {
  const account = await db.getAccount(accountId);
  if (account === null || account.syncVersion !== syncVersion) return;
  const now = Date.now();
  await db.updateAccount(accountId, {
    providerCursor: undefined,
    fullSync: { startedAt: now, since: now - FULL_SYNC_DAYS * DAY },
    syncVersion: syncVersion + 1,
  });
}

async function sweep(run: SyncRun, startedAt: number) {
  let cursor: string | null = null;
  while (true) {
    const batch = await run.sweepBatch(startedAt, cursor);
    if (batch.done) return;
    cursor = batch.cursor;
  }
}

// Deletes one batch of messages the full sync didn't see. The last batch marks the full sync done.
export async function sweepBatch(
  db: SyncDb,
  { accountId, startedAt, cursor }: { accountId: AccountId; startedAt: number; cursor: string | null },
): Promise<{ done: boolean; cursor: string }> {
  const account = await db.getAccount(accountId);
  // A newer full sync started meanwhile; it will do its own sweep.
  if (account?.fullSync?.startedAt !== startedAt) return { done: true, cursor: "" };

  // Messages near the start of the window are left alone: a provider may count "since" a bit
  // differently (whole days, another time zone). Better to keep a deleted message than to delete
  // a real one.
  const from = account.fullSync.since + DAY;
  const batch = await db.messagesSentSince(accountId, from, { cursor, size: SWEEP_BATCH });
  for (const message of batch.messages) {
    if (message.seenInFullSync !== startedAt) await db.deleteMessage(accountId, message.providerMessageId);
  }

  if (batch.done) await db.updateAccount(accountId, { fullSync: undefined });
  return { done: batch.done, cursor: batch.cursor };
}

function toSyncedChange(change: Change): SyncedChange {
  if (change.type === "delete") return change;
  const m = change.message;
  // Subject, snippet and providerTagNames are deliberately not stored (SPEC.md "Data: what lives
  // where"). Triage (step 5) will read them from the page while it's in memory.
  return {
    type: "upsert",
    message: {
      providerMessageId: m.providerMessageId,
      providerThreadId: m.providerThreadId,
      internetMessageId: m.internetMessageId,
      fromAddress: m.from.address,
      fromName: m.from.name,
      to: m.to,
      cc: m.cc,
      sentAt: m.sentAt.getTime(),
      location: m.location,
      isRead: m.isRead,
      isStarred: m.isStarred,
      hints: m.hints,
      hasAttachments: m.hasAttachments,
      unsubscribe: m.unsubscribe,
    },
  };
}
