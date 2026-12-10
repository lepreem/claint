// The sync engine: keeps each account's rows in the `messages` table matching what the provider has.
// The rules it follows (how far back a full sync goes, what the sweep deletes) are in
// packages/core/src/sync.ts.
//
// syncAccount (an action, because it calls the provider over the network) loops:
//   1. getAccount: read the account row: where sync left off (its cursor) and its syncVersion
//   2. ask the adapter for the changes since that cursor
//   3. savePage: save the changes AND the new cursor, in one transaction
// until the adapter says there's nothing more right now. Because step 3 is one transaction, the
// changes and the cursor can't get out of step: if anything fails, neither is saved, and the next
// run asks for the same changes again.
//
// Two syncs of one account at once (a push and a timer): every save adds one to the account's
// syncVersion, and a save only happens if the version is still the one that sync read in step 1.
// The sync that fell behind stops.
//
// Full sync: with no cursor (a new account, or the provider has forgotten our old cursor and
// throws CursorExpiredError) we download everything from the last FULL_SYNC_DAYS. That download
// says what exists, not what was deleted while we weren't looking. So every message it saves is
// stamped with the full sync's start time, and once it's done, sweepBatch deletes the messages in
// that window without the stamp ("mark and sweep").

import { missedByFullSync, newFullSync, sweepFrom } from "@claint/core";
import {
  type ChangePage,
  CursorExpiredError,
  type ProviderMessage,
  adapterFor,
} from "@claint/providers";
import { type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { fakeMailboxStore } from "./dev/fakeProvider";
import { deleteMessage, findMessage } from "./lib/messages";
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
    for (let pages = 0; pages < PAGES_PER_RUN; pages++) {
      const account = await ctx.runQuery(internal.sync.getAccount, {
        accountId,
      });
      if (account === null || account.status !== "active") return;
      const { syncVersion, fullSyncInProgress: fullSync } = account;

      const isOnboarding = account.providerCursor === undefined && fullSync === undefined;

      if (isOnboarding) {
        await ctx.runMutation(internal.sync.startFullSync, {
          accountId,
          syncVersion,
        });
        continue;
      }

      const adapter = adapterFor(
        account.provider,
        // Decrypting sealedCredentials comes with the Gmail adapter (step 4).
        { address: account.address, credentials: null },
        // Where the fake adapter keeps its pretend mailbox. Real adapters ignore it.
        { fakeMailboxes: fakeMailboxStore(ctx) },
      );
      let page: ChangePage;
      try {
        page = await adapter.listChanges(account.providerCursor ?? null, {
          pageSize,
          since: fullSync && new Date(fullSync.since),
        });
      } catch (error) {
        if (!(error instanceof CursorExpiredError)) throw error;
        await ctx.runMutation(internal.sync.startFullSync, {
          accountId,
          syncVersion,
        });
        continue;
      }

      const saved = await ctx.runMutation(internal.sync.savePage, {
        accountId,
        syncVersion,
        changes: page.changes.map((change): SyncedChange =>
          change.type === "upsert"
            ? { type: "upsert", message: toSyncedMessage(change.message) }
            : change,
        ),
        cursor: page.cursor,
      });
      // Another sync of this account saved first. It carries on from there; this one stops.
      if (!saved) return;

      if (!page.hasMore) {
        if (fullSync) {
          let cursor: string | null = null;
          let done = false;
          while (!done) {
            ({ done, cursor } = await ctx.runMutation(internal.sync.sweepBatch, {
              accountId,
              startedAt: fullSync.startedAt,
              cursor,
            }));
          }
        }
        return;
      }
    }
    await ctx.scheduler.runAfter(0, internal.sync.syncAccount, {
      accountId,
      pageSize,
    });
  },
});

export const getAccount = internalQuery({
  args: { accountId: v.id("accounts") },
  handler: (ctx, { accountId }): Promise<Doc<"accounts"> | null> =>
    ctx.db.get("accounts", accountId),
});

// Saves one page of changes and the cursor that comes after it, if no other sync has saved
// anything since this one read the account. Returns whether it saved.
export const savePage = internalMutation({
  args: {
    accountId: v.id("accounts"),
    syncVersion: v.number(),
    changes: v.array(syncedChange),
    cursor: v.any(),
  },
  handler: async (ctx, { accountId, syncVersion, changes, cursor }): Promise<boolean> => {
    const account = await ctx.db.get("accounts", accountId);
    if (account === null || account.syncVersion !== syncVersion) return false;
    const stamp = account.fullSyncInProgress
      ? { seenInFullSync: account.fullSyncInProgress.startedAt }
      : {};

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

    await ctx.db.patch("accounts", accountId, {
      providerCursor: cursor,
      syncVersion: syncVersion + 1,
      lastSyncedAt: Date.now(),
    });
    return true;
  },
});

// Forget the cursor, so the next listChanges downloads everything again.
export const startFullSync = internalMutation({
  args: { accountId: v.id("accounts"), syncVersion: v.number() },
  handler: async (ctx, { accountId, syncVersion }) => {
    const account = await ctx.db.get("accounts", accountId);
    if (account === null || account.syncVersion !== syncVersion) return;
    await ctx.db.patch("accounts", accountId, {
      providerCursor: undefined,
      fullSyncInProgress: newFullSync(Date.now()),
      syncVersion: syncVersion + 1,
    });
  },
});

// Deletes one batch of messages the full sync didn't see. The last batch marks the full sync done.
export const sweepBatch = internalMutation({
  args: {
    accountId: v.id("accounts"),
    startedAt: v.number(),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { accountId, startedAt, cursor }) => {
    const account = await ctx.db.get("accounts", accountId);
    const fullSync = account?.fullSyncInProgress;
    // A newer full sync started meanwhile; it will do its own sweep.
    if (fullSync?.startedAt !== startedAt) return { done: true, cursor: "" };

    const batch = await ctx.db
      .query("messages")
      .withIndex("by_account_sent", (q) =>
        q.eq("accountId", accountId).gte("sentAt", sweepFrom(fullSync)),
      )
      .paginate({ numItems: SWEEP_BATCH, cursor });
    for (const message of batch.page) {
      if (missedByFullSync(message, fullSync)) await deleteMessage(ctx, message._id);
    }

    if (batch.isDone)
      await ctx.db.patch("accounts", accountId, {
        fullSyncInProgress: undefined,
      });
    return { done: batch.isDone, cursor: batch.continueCursor };
  },
});

// A provider's message as a row for the messages table. Subject, snippet and providerTagNames are
// deliberately left out: we don't store them (SPEC.md "Data: what lives where"). Triage (step 5)
// will read them from the page while it's in memory.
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
