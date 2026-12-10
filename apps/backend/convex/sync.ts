// Sync's entry points. What they do is in src/sync.ts; each one here wraps one of its functions:
// an action for the loop (it calls the provider over the network), and a query or mutation (one
// transaction) for each database step.

import { adapterFor } from "@claint/providers";
import { v } from "convex/values";
import * as Sync from "../src/sync";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { syncDb } from "./db";
import { fakeMailboxStore } from "./fakeProvider";
import { syncedMessage } from "./schema";

const syncedChange = v.union(
  v.object({ type: v.literal("upsert"), message: syncedMessage }),
  v.object({ type: v.literal("delete"), providerMessageId: v.string() }),
);

export const syncAccount = internalAction({
  // pageSize: only tests change it.
  args: { accountId: v.id("accounts"), pageSize: v.optional(v.number()) },
  handler: (ctx, { accountId, pageSize }): Promise<void> =>
    Sync.syncAccount(
      {
        getAccount: () => ctx.runQuery(internal.sync.getAccount, { accountId }),
        adapter: (account) =>
          adapterFor(
            account.provider,
            // Decrypting sealedCredentials comes with the Gmail adapter (step 4).
            { address: account.address, credentials: null },
            { fakeMailboxes: fakeMailboxStore(ctx) },
          ),
        startFullSync: async (syncVersion) => {
          await ctx.runMutation(internal.sync.startFullSync, { accountId, syncVersion });
        },
        savePage: (syncVersion, changes, cursor) =>
          ctx.runMutation(internal.sync.savePage, { accountId, syncVersion, changes, cursor }),
        sweepBatch: (startedAt, cursor) => ctx.runMutation(internal.sync.sweepBatch, { accountId, startedAt, cursor }),
        continueLater: async () => {
          await ctx.scheduler.runAfter(0, internal.sync.syncAccount, { accountId, pageSize });
        },
      },
      pageSize,
    ),
});

export const getAccount = internalQuery({
  args: { accountId: v.id("accounts") },
  handler: (ctx, { accountId }): Promise<Doc<"accounts"> | null> => ctx.db.get(accountId),
});

export const savePage = internalMutation({
  args: { accountId: v.id("accounts"), syncVersion: v.number(), changes: v.array(syncedChange), cursor: v.any() },
  handler: (ctx, page): Promise<boolean> => Sync.savePage(syncDb(ctx.db), page),
});

export const startFullSync = internalMutation({
  args: { accountId: v.id("accounts"), syncVersion: v.number() },
  handler: (ctx, { accountId, syncVersion }): Promise<void> =>
    Sync.startFullSync(syncDb(ctx.db), accountId, syncVersion),
});

export const sweepBatch = internalMutation({
  args: { accountId: v.id("accounts"), startedAt: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: (ctx, args): Promise<{ done: boolean; cursor: string }> => Sync.sweepBatch(syncDb(ctx.db), args),
});
