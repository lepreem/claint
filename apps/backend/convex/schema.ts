// Database schema. See SPEC.md "Mailbox model" and "Data: what lives where".
//
// Conventions:
// - A `provider` prefix means adapter-specific: only the adapter for that account
//   (@claint/providers) reads its meaning. The rest of the app stores it, passes it back, and at
//   most compares two values for equality. The one exception is `accounts.provider`, which the app
//   reads to pick the adapter.
// - `sealed` fields hold data encrypted with the user's key. The database only ever sees
//   ciphertext.
// - Convex has no unique constraints. Where a comment says "unique", the mutations that write
//   the table check the index before inserting. Convex runs each mutation as one isolated
//   transaction, so the check and the insert can't be split by another write.
// - Times are milliseconds since the epoch (Convex has no date type).

import { type Address, type Hints, LOCATIONS, PROVIDERS, type Unsubscribe } from "@claint/core";
import { defineSchema, defineTable } from "convex/server";
import { type Infer, v } from "convex/values";

const literals = <T extends string>(values: readonly T[]) =>
  v.union(...values.map((value) => v.literal(value)));

export const provider = literals(PROVIDERS);
export const location = literals(LOCATIONS);

export const address = v.object({ address: v.string(), name: v.optional(v.string()) });

export const hints = v.object({
  promotional: v.optional(v.boolean()),
  bulk: v.optional(v.boolean()),
  providerImportant: v.optional(v.boolean()),
  providerSpam: v.optional(v.boolean()),
});

export const unsubscribe = v.object({
  url: v.optional(v.string()),
  mailto: v.optional(v.string()),
  oneClick: v.optional(v.boolean()),
});

// The validators above must describe exactly the types in @claint/core. These lines stop
// compiling if the two drift apart.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
true satisfies Same<Infer<typeof address>, Address>;
true satisfies Same<Infer<typeof hints>, Hints>;
true satisfies Same<Infer<typeof unsubscribe>, Unsubscribe>;

// The part of a message row that sync copies from the provider. Everything else on the row is ours.
export const syncedMessage = v.object({
  // Unique per account.
  providerMessageId: v.string(),
  providerThreadId: v.string(),
  // The Message-ID header. Same value in two accounts = the same email (cc'd to both).
  internetMessageId: v.optional(v.string()),

  fromAddress: v.string(),
  fromName: v.optional(v.string()),
  to: v.array(address),
  cc: v.array(address),
  sentAt: v.number(),

  location,
  isRead: v.boolean(),
  isStarred: v.boolean(),
  hints,
  hasAttachments: v.boolean(),
  unsubscribe: v.optional(unsubscribe),
});
export type SyncedMessage = Infer<typeof syncedMessage>;

export default defineSchema({
  users: defineTable({
    // Unique.
    email: v.string(),
    // This user's data key, encrypted with the server's master key (envelope encryption).
    sealedDataKey: v.bytes(),
  }).index("by_email", ["email"]),

  accounts: defineTable({
    userId: v.id("users"),
    // Which adapter handles this account. The only place the app knows a provider exists.
    provider,
    address: v.string(),
    displayName: v.optional(v.string()),
    status: v.union(v.literal("active"), v.literal("needs_reauth"), v.literal("disabled")),
    // OAuth tokens etc, encrypted with the user's key.
    sealedCredentials: v.optional(v.bytes()),
  })
    // Unique per (userId, provider, address).
    .index("by_user_provider_address", ["userId", "provider", "address"]),

  // Where syncing an account stands. Kept apart from `accounts` because it changes with every page
  // sync saves, while the account itself doesn't change during a sync. See convex/sync.ts.
  syncStates: defineTable({
    // Unique: one sync state per account. Missing until the account's first sync starts.
    accountId: v.id("accounts"),
    // Where sync left off, in whatever shape the adapter needs (Gmail: a historyId,
    // Outlook: a delta link per folder, ...). Missing while a full sync hasn't saved its first page.
    providerCursor: v.optional(v.any()),
    // Goes up by one each time sync saves something. A sync only saves if this is still the
    // version it last saw, so two syncs of one account can't overwrite each other.
    version: v.number(),
    // A full sync (a download from scratch) that hasn't finished yet. The sync that started it
    // keeps going until it's done; if that sync is interrupted, the next one carries on.
    unfinishedFullSync: v.optional(v.object({ startedAt: v.number(), since: v.number() })),
    lastSyncedAt: v.optional(v.number()),
  }).index("by_account", ["accountId"]),

  // Our own tags, created by the AI or the user. Provider labels, folders and categories are never
  // stored (SPEC.md "Mailbox model"). The UI shows tags as folders.
  tags: defineTable({
    userId: v.id("users"),
    // Unique per user.
    name: v.string(),
  }).index("by_user_name", ["userId", "name"]),

  messages: defineTable({
    userId: v.id("users"),
    accountId: v.id("accounts"),
    ...syncedMessage.fields,
    // Which full sync last saw this message (its `startedAt`). At the end of a full sync, messages
    // it didn't see are gone from the provider and get deleted. See convex/sync.ts.
    seenInFullSync: v.optional(v.number()),
  })
    .index("by_account_provider_message", ["accountId", "providerMessageId"])
    .index("by_account_thread", ["accountId", "providerThreadId"])
    .index("by_account_sent", ["accountId", "sentAt"])
    .index("by_user_location_sent", ["userId", "location", "sentAt"])
    .index("by_user_from", ["userId", "fromAddress"])
    .index("by_user_internet_id", ["userId", "internetMessageId"]),

  // Which messages have which tags. A separate table because Convex indexes can't look inside
  // arrays: "all messages tagged Receipts" needs an index on tagId.
  messageTags: defineTable({
    userId: v.id("users"),
    messageId: v.id("messages"),
    tagId: v.id("tags"),
  })
    .index("by_message", ["messageId"])
    .index("by_tag", ["tagId"]),

  // The AI's notes about one message. The searchable form of an email we don't store.
  indexCards: defineTable({
    userId: v.id("users"),
    // Unique.
    messageId: v.id("messages"),
    // IndexCardContent (subject, summary, identifiers, keywords) as encrypted JSON.
    sealed: v.bytes(),
    // Keyed hashes of each normalized word in the card ("blind index"), space-separated. Lets us
    // find exact words like "a-4471" without the database ever seeing the word itself.
    searchTokens: v.string(),
    // Which model/prompt wrote this card, so we can rebuild old cards when we improve them.
    generatedBy: v.optional(v.string()),
  })
    .index("by_message", ["messageId"])
    .searchIndex("search_tokens", { searchField: "searchTokens", filterFields: ["userId"] }),

  // DEV ONLY. Where the fake provider keeps each fake mailbox between function runs, since the
  // fake has no servers of its own (FakeMailboxStore in @claint/providers). Unused by real
  // providers. Unique per address.
  devFakeMailboxes: defineTable({
    address: v.string(),
    // FakeMailboxState. Only the fake adapter reads it.
    state: v.any(),
  }).index("by_address", ["address"]),
});
