// The database tables. Conventions (provider prefix, sealed fields, "unique"): DEVELOPMENT.md.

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

// Stops compiling if the validators above drift from the types in @claint/core.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
true satisfies Same<Infer<typeof address>, Address>;
true satisfies Same<Infer<typeof hints>, Hints>;
true satisfies Same<Infer<typeof unsubscribe>, Unsubscribe>;

// What sync copies from the provider onto a message row.
export const syncedMessage = v.object({
  providerMessageId: v.string(), // unique per account
  providerThreadId: v.string(),
  // The Message-ID header: the same email cc'd to two accounts has the same one.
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
    email: v.string(), // unique
    sealedDataKey: v.bytes(), // the user's key, encrypted with the server's master key
  }).index("by_email", ["email"]),

  accounts: defineTable({
    userId: v.id("users"),
    provider,
    address: v.string(),
    displayName: v.optional(v.string()),
    status: v.union(v.literal("active"), v.literal("needs_reauth"), v.literal("disabled")),
    sealedCredentials: v.optional(v.bytes()), // OAuth tokens
  }).index("by_user_provider_address", ["userId", "provider", "address"]), // unique

  // Kept apart from accounts because it changes with every saved page.
  syncStates: defineTable({
    accountId: v.id("accounts"), // unique
    providerCursor: v.optional(v.any()),
    version: v.number(),
    unfinishedFullSync: v.optional(v.object({ startedAt: v.number(), since: v.number() })),
    lastSyncedAt: v.optional(v.number()),
  }).index("by_account", ["accountId"]),

  // Our own tags only. Provider labels and folders are never stored (SPEC.md "Mailbox model").
  tags: defineTable({
    userId: v.id("users"),
    name: v.string(), // unique per user
  }).index("by_user_name", ["userId", "name"]),

  messages: defineTable({
    userId: v.id("users"),
    accountId: v.id("accounts"),
    ...syncedMessage.fields,
    seenInFullSync: v.optional(v.number()), // startedAt of the last full sync that saw it
  })
    .index("by_account_provider_message", ["accountId", "providerMessageId"])
    .index("by_account_thread", ["accountId", "providerThreadId"])
    .index("by_account_sent", ["accountId", "sentAt"])
    .index("by_user_location_sent", ["userId", "location", "sentAt"])
    .index("by_user_from", ["userId", "fromAddress"])
    .index("by_user_internet_id", ["userId", "internetMessageId"]),

  // A table of its own because Convex indexes can't look inside arrays.
  messageTags: defineTable({
    userId: v.id("users"),
    messageId: v.id("messages"),
    tagId: v.id("tags"),
  })
    .index("by_message", ["messageId"])
    .index("by_tag", ["tagId"]),

  // The AI's notes about one message: the searchable stand-in for an email we don't store.
  indexCards: defineTable({
    userId: v.id("users"),
    messageId: v.id("messages"), // unique
    sealed: v.bytes(), // subject, summary, identifiers, keywords
    // Keyed hashes of the card's words ("blind index"): exact-word search without the database
    // seeing the words.
    searchTokens: v.string(),
    generatedBy: v.optional(v.string()), // which model/prompt, to find cards worth rebuilding
  })
    .index("by_message", ["messageId"])
    .searchIndex("search_tokens", { searchField: "searchTokens", filterFields: ["userId"] }),

  // Dev only: the fake provider's mailboxes, since it has no servers of its own.
  devFakeMailboxes: defineTable({
    address: v.string(), // unique
    state: v.any(),
  }).index("by_address", ["address"]),
});
