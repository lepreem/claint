// Dev only: the fake provider's storage (the devFakeMailboxes table), and commands that change a
// fake mailbox from outside, to try sync against the local backend:
//
//   bunx convex run dev/fakeProvider:createAccount '{"address": "alex@example.com"}'
//   bunx convex run dev/fakeProvider:receive '{"address": "alex@example.com", "subject": "Hi"}'
//   bunx convex run dev/fakeProvider:deletePermanently '{"address": "alex@example.com", "providerMessageId": "m-001"}'
//   bunx convex run dev/fakeProvider:forgetHistory '{"address": "alex@example.com"}'
//   bunx convex run dev/fakeProvider:sync '{"address": "alex@example.com"}'
//
// receive and deletePermanently start a sync right away, like a Gmail push notification.
// "notify": false skips that, as if our server were down.

import {
  type FakeMailboxState,
  type FakeMailboxStore,
  loadFakeMailbox,
  saveFakeMailbox,
} from "@claint/providers";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  type ActionCtx,
  internalAction,
  internalMutation,
  internalQuery,
} from "../_generated/server";

export function fakeMailboxStore(ctx: ActionCtx): FakeMailboxStore {
  return {
    load: (address) => ctx.runQuery(internal.dev.fakeProvider.load, { address }),
    save: async (address, state) => {
      await ctx.runMutation(internal.dev.fakeProvider.save, { address, state });
    },
  };
}

export const load = internalQuery({
  args: { address: v.string() },
  handler: async (ctx, { address }): Promise<FakeMailboxState | null> => {
    const row = await ctx.db
      .query("devFakeMailboxes")
      .withIndex("by_address", (q) => q.eq("address", address))
      .unique();
    return row?.state ?? null;
  },
});

export const save = internalMutation({
  args: { address: v.string(), state: v.any() },
  handler: async (ctx, { address, state }) => {
    const row = await ctx.db
      .query("devFakeMailboxes")
      .withIndex("by_address", (q) => q.eq("address", address))
      .unique();
    if (row) await ctx.db.patch("devFakeMailboxes", row._id, { state });
    else await ctx.db.insert("devFakeMailboxes", { address, state });
  },
});

// The mailbox starts as the sample mailbox.
export const createAccount = internalMutation({
  args: { address: v.string() },
  handler: async (ctx, { address }): Promise<Id<"accounts">> => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", address))
      .unique();
    const userId =
      user?._id ??
      (await ctx.db.insert("users", { email: address, sealedDataKey: new ArrayBuffer(0) }));
    const existing = await ctx.db
      .query("accounts")
      .withIndex("by_user_provider_address", (q) =>
        q.eq("userId", userId).eq("provider", "fake").eq("address", address),
      )
      .unique();
    if (existing) return existing._id;

    const accountId = await ctx.db.insert("accounts", {
      userId,
      provider: "fake",
      address,
      status: "active",
    });
    await ctx.scheduler.runAfter(0, internal.sync.syncAccount, { accountId });
    return accountId;
  },
});

export const receive = internalAction({
  args: {
    address: v.string(),
    subject: v.string(),
    text: v.optional(v.string()),
    notify: v.optional(v.boolean()),
  },
  handler: async (ctx, { address, subject, text, notify = true }) => {
    const store = fakeMailboxStore(ctx);
    const mailbox = await loadFakeMailbox(store, address);
    const id = `m-dev-${Date.now()}`;
    mailbox.deliver(
      {
        providerMessageId: id,
        providerThreadId: `t-${id}`,
        internetMessageId: `<${id}@fake.example>`,
        from: { address: "someone@example.com", name: "Someone" },
        to: [{ address }],
        cc: [],
        subject,
        sentAt: new Date(),
        location: "inbox",
        providerTagNames: [],
        isRead: false,
        isStarred: false,
        hints: {},
        hasAttachments: false,
      },
      { text: text ?? subject },
    );
    await saveFakeMailbox(store, address, mailbox);

    if (notify) await ctx.runMutation(internal.dev.fakeProvider.sync, { address });
  },
});

// Gone for good, as when the user empties the trash in Gmail itself.
export const deletePermanently = internalAction({
  args: { address: v.string(), providerMessageId: v.string(), notify: v.optional(v.boolean()) },
  handler: async (ctx, { address, providerMessageId, notify = true }) => {
    const store = fakeMailboxStore(ctx);
    const mailbox = await loadFakeMailbox(store, address);
    mailbox.remove(providerMessageId);
    await saveFakeMailbox(store, address, mailbox);

    if (notify) await ctx.runMutation(internal.dev.fakeProvider.sync, { address });
  },
});

// Like Gmail forgetting history after about a week: the next sync's cursor has expired.
export const forgetHistory = internalAction({
  args: { address: v.string() },
  handler: async (ctx, { address }) => {
    const store = fakeMailboxStore(ctx);
    const mailbox = await loadFakeMailbox(store, address);
    mailbox.forgetHistory();
    await saveFakeMailbox(store, address, mailbox);
  },
});

export const sync = internalMutation({
  args: { address: v.string() },
  handler: async (ctx, { address }) => {
    const accounts = await ctx.db.query("accounts").collect();
    const account = accounts.find((a) => a.provider === "fake" && a.address === address);
    if (!account)
      throw new Error(`no fake account for ${address}; run dev/fakeProvider:createAccount first`);
    await ctx.scheduler.runAfter(0, internal.sync.syncAccount, { accountId: account._id });
  },
});
