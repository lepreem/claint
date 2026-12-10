// The sync engine: keeps each account's `messages` rows matching what the provider has.
//
// One run of syncAccount (an action, because adapters call the provider over the network) loops:
//   1. read the account: where sync left off (its cursor) and its syncVersion
//   2. ask the adapter for the changes since that cursor
//   3. savePage (a mutation) saves the changes AND the new cursor in one transaction
// until the adapter says there's nothing more right now. Because step 3 is one transaction, the
// changes and the cursor can't get out of step: if anything fails, neither is saved, and the next
// run asks for the same changes again.
//
// Full sync: with no cursor (a new account, or the provider has forgotten our old cursor and
// throws CursorExpiredError) we download everything from the last FULL_SYNC_DAYS. That download
// says what exists, not what was deleted while we weren't looking. So every message it brings in
// is stamped with the full sync's start time, and once it's done, messages in that window without
// the stamp are deleted ("mark and sweep").

import { type Change, type ChangePage, CursorExpiredError, adapterFor } from "@claint/providers";
import { type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction, internalMutation, internalQuery } from "./_generated/server";
import { fakeMailboxStore } from "./fakeProvider";
import { deleteMessage } from "./messages";
import { type SyncedMessage, syncedMessage } from "./schema";

const DAY = 24 * 60 * 60 * 1000;
const FULL_SYNC_DAYS = 90;
const PAGE_SIZE = 100;
// After this many pages a run hands over to a fresh run, to stay inside Convex's time limit.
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
      const account = await ctx.runQuery(internal.sync.getAccount, { accountId });
      if (account === null || account.status !== "active") return;
      const { syncVersion, fullSync } = account;

      if (account.providerCursor === undefined && fullSync === undefined) {
        await ctx.runMutation(internal.sync.startFullSync, { accountId, syncVersion });
        continue;
      }

      const adapter = adapterFor(
        account.provider,
        // Decrypting sealedCredentials comes with the Gmail adapter (step 4).
        { address: account.address, credentials: null },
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
        await ctx.runMutation(internal.sync.startFullSync, { accountId, syncVersion });
        continue;
      }

      const saved = await ctx.runMutation(internal.sync.savePage, {
        accountId,
        syncVersion,
        changes: page.changes.map(toSyncedChange),
        cursor: page.cursor,
      });
      // Another sync of this account saved first. It carries on from there; this one stops.
      if (!saved) return;

      if (!page.hasMore) {
        if (fullSync) await sweep(ctx, accountId, fullSync.startedAt);
        return;
      }
    }
    await ctx.scheduler.runAfter(0, internal.sync.syncAccount, { accountId, pageSize });
  },
});

export const getAccount = internalQuery({
  args: { accountId: v.id("accounts") },
  handler: (ctx, { accountId }): Promise<Doc<"accounts"> | null> => ctx.db.get(accountId),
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
    const account = await ctx.db.get(accountId);
    if (account === null || account.syncVersion !== syncVersion) return false;
    const stamp = account.fullSync ? { seenInFullSync: account.fullSync.startedAt } : {};

    for (const change of changes) {
      const providerMessageId =
        change.type === "upsert" ? change.message.providerMessageId : change.providerMessageId;
      const existing = await ctx.db
        .query("messages")
        .withIndex("by_account_provider_message", (q) =>
          q.eq("accountId", accountId).eq("providerMessageId", providerMessageId),
        )
        .unique();

      if (change.type === "delete") {
        if (existing) await deleteMessage(ctx, existing._id);
      } else if (existing) {
        await ctx.db.patch(existing._id, { ...unsetSyncedFields, ...change.message, ...stamp });
      } else {
        await ctx.db.insert("messages", { userId: account.userId, accountId, ...change.message, ...stamp });
      }
    }

    await ctx.db.patch(accountId, {
      providerCursor: cursor,
      syncVersion: syncVersion + 1,
      lastSyncedAt: Date.now(),
    });
    return true;
  },
});

// Forget the cursor and download everything again.
export const startFullSync = internalMutation({
  args: { accountId: v.id("accounts"), syncVersion: v.number() },
  handler: async (ctx, { accountId, syncVersion }) => {
    const account = await ctx.db.get(accountId);
    if (account === null || account.syncVersion !== syncVersion) return;
    const now = Date.now();
    await ctx.db.patch(accountId, {
      providerCursor: undefined,
      fullSync: { startedAt: now, since: now - FULL_SYNC_DAYS * DAY },
      syncVersion: syncVersion + 1,
    });
  },
});

async function sweep(ctx: ActionCtx, accountId: Id<"accounts">, startedAt: number) {
  let cursor: string | null = null;
  while (true) {
    const batch: { done: boolean; cursor: string } = await ctx.runMutation(internal.sync.sweepBatch, {
      accountId,
      startedAt,
      cursor,
    });
    if (batch.done) return;
    cursor = batch.cursor;
  }
}

// Deletes one batch of messages the full sync didn't see. The last batch marks the full sync done.
export const sweepBatch = internalMutation({
  args: { accountId: v.id("accounts"), startedAt: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { accountId, startedAt, cursor }) => {
    const account = await ctx.db.get(accountId);
    // A newer full sync started meanwhile; it will do its own sweep.
    if (account?.fullSync?.startedAt !== startedAt) return { done: true, cursor: "" };

    // Messages near the start of the window are left alone: a provider may count "since" a bit
    // differently (whole days, another time zone). Better to keep a deleted message than to delete
    // a real one.
    const from = account.fullSync.since + DAY;
    const page = await ctx.db
      .query("messages")
      .withIndex("by_account_sent", (q) => q.eq("accountId", accountId).gte("sentAt", from))
      .paginate({ numItems: SWEEP_BATCH, cursor });
    for (const message of page.page) {
      if (message.seenInFullSync !== startedAt) await deleteMessage(ctx, message._id);
    }

    if (page.isDone) await ctx.db.patch(accountId, { fullSync: undefined });
    return { done: page.isDone, cursor: page.continueCursor };
  },
});

// Every synced field set to undefined. patch() leaves fields it isn't given untouched, so without
// this a field the provider stopped sending (say, the unsubscribe link) would keep its old value.
const unsetSyncedFields = Object.fromEntries(
  Object.keys(syncedMessage.fields).map((key) => [key, undefined]),
) as Partial<SyncedMessage>;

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
