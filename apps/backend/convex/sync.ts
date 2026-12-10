// Keeps an account's messages matching what its provider has. How it works: SPEC.md "Sync".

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
// A run hands over to a fresh run after this many pages, to stay inside Convex's action time limit.
const PAGES_PER_RUN = 50;
const SWEEP_BATCH = 500;

const syncedChange = v.union(
  v.object({ type: v.literal("upsert"), message: syncedMessage }),
  v.object({ type: v.literal("delete"), providerMessageId: v.string() }),
);
type SyncedChange = Infer<typeof syncedChange>;

export const syncAccount = internalAction({
  args: { accountId: v.id("accounts"), pageSize: v.optional(v.number()) },
  handler: async (ctx, { accountId, pageSize = PAGE_SIZE }): Promise<void> => {
    const account = await ctx.runQuery(internal.sync.getAccount, { accountId });
    const canSync = account !== null && account.status === "active";
    if (!canSync) return;

    const adapter = adapterFor(
      account.provider,
      // TODO(step 4): decrypt sealedCredentials.
      { address: account.address, credentials: null },
      { fakeMailboxes: fakeMailboxStore(ctx) },
    );

    // Each mutation returns the new sync state, or null if another sync of this account saved
    // first. That sync carries on; this one stops.
    let syncState = await ctx.runQuery(internal.sync.getSyncState, { accountId });
    const isOnboarding = syncState === null;
    if (isOnboarding) {
      syncState = await ctx.runMutation(internal.sync.resetSyncState, { accountId, version: null });
    }

    for (let pages = 0; pages < PAGES_PER_RUN; pages++) {
      if (syncState === null) return;
      const unfinishedFullSync = syncState.unfinishedFullSync;

      let page: ChangePage;
      try {
        page = await adapter.listChanges(syncState.providerCursor ?? null, {
          pageSize,
          since: unfinishedFullSync && new Date(unfinishedFullSync.since),
        });
      } catch (error) {
        const isCursorExpired = error instanceof CursorExpiredError;
        if (!isCursorExpired) throw error;
        syncState = await ctx.runMutation(internal.sync.resetSyncState, {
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
        const shouldSweep = syncState !== null && unfinishedFullSync !== undefined;
        if (shouldSweep) await sweep(ctx, accountId, unfinishedFullSync.startedAt);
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

// Forgets the cursor, so the pages that follow are a full sync. `version` is null for an account
// with no sync state yet.
export const resetSyncState = internalMutation({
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

    // During a full sync, every message saved is stamped, so the sweep can tell which ones it saw.
    const unfinishedFullSync = syncState.unfinishedFullSync;
    const fullSyncStamp = unfinishedFullSync
      ? { seenInFullSync: unfinishedFullSync.startedAt }
      : {};

    for (const change of changes) {
      if (change.type === "delete") {
        const existing = await findMessage(ctx, accountId, change.providerMessageId);
        if (existing) await deleteMessage(ctx, existing._id);
        continue;
      }

      const message = change.message;
      const existing = await findMessage(ctx, accountId, message.providerMessageId);
      if (existing) {
        await ctx.db.patch("messages", existing._id, {
          ...unsetSyncedFields,
          ...message,
          ...fullSyncStamp,
        });
      } else {
        await ctx.db.insert("messages", {
          userId: account.userId,
          accountId,
          ...message,
          ...fullSyncStamp,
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

// Deletes one batch of messages the full sync didn't see. The last batch ends the full sync.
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
    const unfinishedFullSync = syncState?.unfinishedFullSync;
    // If a newer full sync started meanwhile, it does its own sweep.
    const isSameFullSync =
      syncState !== null &&
      unfinishedFullSync !== undefined &&
      unfinishedFullSync.startedAt === startedAt;
    if (!isSameFullSync) return { isDone: true, cursor: "" };

    const batch = await ctx.db
      .query("messages")
      .withIndex("by_account_sent", (q) =>
        q.eq("accountId", accountId).gte("sentAt", sweepFrom(unfinishedFullSync)),
      )
      .paginate({ numItems: SWEEP_BATCH, cursor });
    for (const message of batch.page) {
      const isGoneFromProvider = missedByFullSync(message, unfinishedFullSync);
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

function toSyncedChange(change: Change): SyncedChange {
  if (change.type === "delete") return change;
  return { type: "upsert", message: toSyncedMessage(change.message) };
}

// Subject, snippet and providerTagNames are left out: we don't store them (SPEC.md "Data: what
// lives where").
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

// patch() keeps fields it isn't given, so a field the provider stopped sending (say, the
// unsubscribe link) must be set to undefined explicitly to be removed.
const unsetSyncedFields = Object.fromEntries(
  Object.keys(syncedMessage.fields).map((key) => [key, undefined]),
) as Partial<SyncedMessage>;
