// The sync engine: keeps each account's rows in the `messages` table matching what the provider has.
// One account at a time: a user with three Gmail accounts has three separate syncs. The rules it
// follows (how far back a full sync goes, what the sweep deletes) are in packages/core/src/sync.ts.
//
// syncAccount (an action, because it calls the provider over the network) reads the account once,
// then loops:
//   1. ask the adapter for the next page of changes since the sync state's cursor
//   2. savePage: save the changes AND the new cursor, in one transaction
// until the adapter says there's nothing more right now. Because step 2 is one transaction, the
// changes and the cursor can't get out of step: if anything fails, neither is saved, and the next
// run asks for the same changes again.
//
// Two syncs of one account at once (a push and a timer): every save adds one to the sync state's
// version, and a save only happens if the version is still the one that sync last saw. The sync
// that fell behind stops.
//
// Full sync: with no cursor (a new account, or the provider has forgotten our old cursor and
// throws CursorExpiredError) we download everything from the last FULL_SYNC_DAYS. That download
// says what exists, not what was deleted while we weren't looking. So every message it saves is
// stamped with the full sync's start time, and once it's done, sweepBatch deletes the messages in
// that window without the stamp ("mark and sweep").

import { missedByFullSync, newFullSync, sweepFrom } from "@claint/core";
import {
  type Change,
  type ChangePage,
  CursorExpiredError,
  type ProviderMessage,
  adapterFor,
} from "@claint/providers";
import { type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  type ActionCtx,
  type QueryCtx,
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { fakeMailboxStore } from "./dev/fakeProvider";
import { deleteMessage, findMessage } from "./lib/messages";
import type { Account, SyncState } from "./lib/types";
import { type SyncedMessage, syncedMessage } from "./schema";

const PAGE_SIZE = 100;
// After this many pages a run hands over to a fresh run, to stay inside Convex's time limit for an
// action.
const PAGES_PER_RUN = 50;
const SWEEP_BATCH = 500;

const syncedChange = v.union(
  v.object({ type: v.literal("upsert"), message: syncedMessage }),
  v.object({ type: v.literal("delete"), providerMessageId: v.string() }),
);
type SyncedChange = Infer<typeof syncedChange>;

export const syncAccount = internalAction({
  // pageSize: only tests change it.
  args: { accountId: v.id("accounts"), pageSize: v.optional(v.number()) },
  handler: async (ctx, { accountId, pageSize = PAGE_SIZE }): Promise<void> => {
    // The account doesn't change during a sync, so it's read once.
    const account = await ctx.runQuery(internal.sync.getAccount, { accountId });
    const canSync = account !== null && account.status === "active";
    if (!canSync) return;

    const adapter = adapterFor(
      account.provider,
      // Decrypting sealedCredentials comes with the Gmail adapter (step 4).
      { address: account.address, credentials: null },
      // Where the fake adapter keeps its pretend mailbox. Real adapters ignore it.
      { fakeMailboxes: fakeMailboxStore(ctx) },
    );

    // The sync state changes with every page. Each mutation below returns the new one, or null if
    // another sync of this account saved first; that sync carries on, and this one stops.
    let syncState = await ctx.runQuery(internal.sync.getSyncState, { accountId });
    const isOnboarding = syncState === null;
    if (isOnboarding) {
      syncState = await ctx.runMutation(internal.sync.startFullSync, { accountId, version: null });
    }

    for (let pages = 0; pages < PAGES_PER_RUN; pages++) {
      if (syncState === null) return;
      const fullSync = syncState.unfinishedFullSync;

      let page: ChangePage;
      try {
        page = await adapter.listChanges(syncState.providerCursor ?? null, {
          pageSize,
          since: fullSync && new Date(fullSync.since),
        });
      } catch (error) {
        const isCursorExpired = error instanceof CursorExpiredError;
        if (!isCursorExpired) throw error;
        syncState = await ctx.runMutation(internal.sync.startFullSync, {
          accountId,
          version: syncState.version,
        });
        continue;
      }

      syncState = await ctx.runMutation(internal.sync.savePage, {
        accountId,
        version: syncState.version,
        changes: page.changes.map(toSyncedChange),
        cursor: page.cursor,
      });

      const isCaughtUp = !page.hasMore;
      if (isCaughtUp) {
        const finishedFullSync = syncState !== null && fullSync !== undefined;
        if (finishedFullSync) await sweep(ctx, accountId, fullSync.startedAt);
        return;
      }
    }
    await ctx.scheduler.runAfter(0, internal.sync.syncAccount, { accountId, pageSize });
  },
});

export const getAccount = internalQuery({
  args: { accountId: v.id("accounts") },
  handler: (ctx, { accountId }): Promise<Account | null> => ctx.db.get("accounts", accountId),
});

export const getSyncState = internalQuery({
  args: { accountId: v.id("accounts") },
  handler: (ctx, { accountId }): Promise<SyncState | null> => findSyncState(ctx, accountId),
});

// Forgets the cursor, so the next listChanges downloads everything again. `version` is the sync
// state's version as the caller last saw it, or null if the account had no sync state yet.
// Returns the new sync state, or null if another sync saved first.
export const startFullSync = internalMutation({
  args: { accountId: v.id("accounts"), version: v.union(v.number(), v.null()) },
  handler: async (ctx, { accountId, version }): Promise<SyncState | null> => {
    const syncState = await findSyncState(ctx, accountId);
    const isStale = (syncState?.version ?? null) !== version;
    if (isStale) return null;

    const unfinishedFullSync = newFullSync(Date.now());
    if (syncState === null) {
      const id = await ctx.db.insert("syncStates", { accountId, version: 1, unfinishedFullSync });
      return ctx.db.get("syncStates", id);
    }
    await ctx.db.patch("syncStates", syncState._id, {
      providerCursor: undefined,
      version: syncState.version + 1,
      unfinishedFullSync,
    });
    return ctx.db.get("syncStates", syncState._id);
  },
});

// Saves one page of changes and the cursor that comes after it. Returns the new sync state, or
// null if another sync saved something since this one last saw the sync state.
export const savePage = internalMutation({
  args: {
    accountId: v.id("accounts"),
    version: v.number(),
    changes: v.array(syncedChange),
    cursor: v.any(),
  },
  handler: async (ctx, { accountId, version, changes, cursor }): Promise<SyncState | null> => {
    const syncState = await findSyncState(ctx, accountId);
    const isStale = syncState === null || syncState.version !== version;
    if (isStale) return null;
    const account = await ctx.db.get("accounts", accountId);
    if (account === null) return null;

    const fullSync = syncState.unfinishedFullSync;
    const stamp = fullSync ? { seenInFullSync: fullSync.startedAt } : {};
    for (const change of changes) {
      const providerMessageId =
        change.type === "upsert" ? change.message.providerMessageId : change.providerMessageId;
      const existing = await findMessage(ctx, accountId, providerMessageId);

      if (change.type === "delete") {
        if (existing) await deleteMessage(ctx, existing._id);
      } else if (existing) {
        await ctx.db.patch("messages", existing._id, {
          ...unsetSyncedFields,
          ...change.message,
          ...stamp,
        });
      } else {
        await ctx.db.insert("messages", {
          userId: account.userId,
          accountId,
          ...change.message,
          ...stamp,
        });
      }
    }

    await ctx.db.patch("syncStates", syncState._id, {
      providerCursor: cursor,
      version: version + 1,
      lastSyncedAt: Date.now(),
    });
    return ctx.db.get("syncStates", syncState._id);
  },
});

async function sweep(ctx: ActionCtx, accountId: Id<"accounts">, startedAt: number) {
  let cursor: string | null = null;
  let isDone = false;
  while (!isDone) {
    ({ isDone, cursor } = await ctx.runMutation(internal.sync.sweepBatch, {
      accountId,
      startedAt,
      cursor,
    }));
  }
}

// Deletes one batch of messages the full sync didn't see. The last batch marks the full sync done.
export const sweepBatch = internalMutation({
  args: {
    accountId: v.id("accounts"),
    startedAt: v.number(),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (
    ctx,
    { accountId, startedAt, cursor },
  ): Promise<{ isDone: boolean; cursor: string }> => {
    const syncState = await findSyncState(ctx, accountId);
    const fullSync = syncState?.unfinishedFullSync;
    // A newer full sync started meanwhile; it will do its own sweep.
    const isSameFullSync =
      syncState !== null && fullSync !== undefined && fullSync.startedAt === startedAt;
    if (!isSameFullSync) return { isDone: true, cursor: "" };

    const batch = await ctx.db
      .query("messages")
      .withIndex("by_account_sent", (q) =>
        q.eq("accountId", accountId).gte("sentAt", sweepFrom(fullSync)),
      )
      .paginate({ numItems: SWEEP_BATCH, cursor });
    for (const message of batch.page) {
      const isGoneFromProvider = missedByFullSync(message, fullSync);
      if (isGoneFromProvider) await deleteMessage(ctx, message._id);
    }

    if (batch.isDone) {
      await ctx.db.patch("syncStates", syncState._id, { unfinishedFullSync: undefined });
    }
    return { isDone: batch.isDone, cursor: batch.continueCursor };
  },
});

function findSyncState(ctx: QueryCtx, accountId: Id<"accounts">) {
  return ctx.db
    .query("syncStates")
    .withIndex("by_account", (q) => q.eq("accountId", accountId))
    .unique();
}

// A provider's change as the savePage mutation takes it. For an upsert, the message becomes a row
// for the messages table. Subject, snippet and providerTagNames are deliberately left out: we
// don't store them (SPEC.md "Data: what lives where"). Triage (step 5) will read them from the
// page while it's in memory.
function toSyncedChange(change: Change): SyncedChange {
  if (change.type === "delete") return change;
  return { type: "upsert", message: toSyncedMessage(change.message) };
}

function toSyncedMessage(m: ProviderMessage): SyncedMessage {
  return {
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
  };
}

// Every synced field set to undefined. patch() leaves fields it isn't given untouched, so without
// this a field the provider stopped sending (say, the unsubscribe link) would keep its old value.
const unsetSyncedFields = Object.fromEntries(
  Object.keys(syncedMessage.fields).map((key) => [key, undefined]),
) as Partial<SyncedMessage>;
