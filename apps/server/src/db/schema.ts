// Database schema. See SPEC.md "Mailbox model" and "Data: what lives where".
//
// Conventions:
// - Columns named `provider*` (other than `accounts.provider`) are owned by the adapter. The rest of
//   the app stores them and passes them back, but never reads their meaning.
// - Tables the client syncs have `version` (set by a trigger from the user's counter, see
//   drizzle/0001_sync_versions.sql) and `deletedAt` (soft delete, so the client learns about
//   deletions).
// - `sealed` columns hold data encrypted with the user's key. Postgres only ever sees ciphertext.

import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Uint8Array }>({ dataType: () => "bytea" });

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const version = () => bigint("version", { mode: "number" }).notNull().default(0);
const deletedAt = () => timestamp("deleted_at", { withTimezone: true });

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  // This user's data key, encrypted with the server's master key (envelope encryption).
  sealedDataKey: bytea("sealed_data_key").notNull(),
  // Last version handed out to this user's rows. Only the sync trigger touches it.
  syncVersion: bigint("sync_version", { mode: "number" }).notNull().default(0),
  createdAt: createdAt(),
});

// One value per adapter. Adding a provider means adding its value here and its adapter in
// src/providers/index.ts (which won't compile until you do).
export const provider = pgEnum("provider", ["fake"]);

export const accountStatus = pgEnum("account_status", ["active", "needs_reauth", "disabled"]);

export const accounts = pgTable(
  "accounts",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    // Which adapter handles this account. The only place the app knows a provider exists.
    provider: provider("provider").notNull(),
    address: text("address").notNull(),
    displayName: text("display_name"),
    status: accountStatus("status").notNull().default("active"),
    // OAuth tokens etc, encrypted with the user's key.
    sealedCredentials: bytea("sealed_credentials"),
    // Where sync left off, in whatever shape the adapter needs (Gmail: a historyId,
    // Outlook: a delta link per folder, ...). Null until the first sync.
    providerCursor: jsonb("provider_cursor"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex("accounts_user_provider_address").on(t.userId, t.provider, t.address),
    index("accounts_user_version").on(t.userId, t.version),
  ],
);

// One tag per name per user, shared across all their accounts: a "Receipts" label in two Gmail
// accounts and a "Receipts" folder in Outlook all show up as one "Receipts" folder in the UI.
export const tags = pgTable(
  "tags",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex("tags_user_name").on(t.userId, t.name),
    index("tags_user_version").on(t.userId, t.version),
  ],
);

// How a tag exists in each account's provider (a Gmail label, an Outlook folder or category).
// Server-only: the client never needs this.
export const tagKind = pgEnum("tag_kind", ["label", "folder", "category"]);

export const accountTags = pgTable(
  "account_tags",
  {
    accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id").notNull().references(() => tags.id, { onDelete: "cascade" }),
    providerTagId: text("provider_tag_id").notNull(),
    // Decides how the adapter writes tag changes back.
    providerKind: tagKind("provider_kind").notNull(),
  },
  (t) => [
    uniqueIndex("account_tags_account_tag").on(t.accountId, t.tagId),
    uniqueIndex("account_tags_account_provider_tag").on(t.accountId, t.providerTagId),
  ],
);

export const location = pgEnum("location", ["inbox", "archive", "sent", "drafts", "spam", "trash"]);

export type Address = { address: string; name?: string };

export type Hints = {
  promotional?: boolean;
  bulk?: boolean;
  providerImportant?: boolean;
  providerSpam?: boolean;
};

// From the List-Unsubscribe headers. Powers one-click unsubscribe in the brand area.
export type Unsubscribe = { url?: string; mailto?: string; oneClick?: boolean };

export const messages = pgTable(
  "messages",
  {
    id: id(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
    providerMessageId: text("provider_message_id").notNull(),
    providerThreadId: text("provider_thread_id").notNull(),
    // The Message-ID header. Same value in two accounts = the same email (cc'd to both).
    internetMessageId: text("internet_message_id"),

    fromAddress: text("from_address").notNull(),
    fromName: text("from_name"),
    to: jsonb("to").$type<Address[]>().notNull().default([]),
    cc: jsonb("cc").$type<Address[]>().notNull().default([]),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),

    location: location("location").notNull(),
    // Tag ids, kept on the message (instead of a join table) so a tag change is a change to the
    // message row, which is what the client sync tracks.
    tagIds: uuid("tag_ids").array().notNull().default(sql`'{}'::uuid[]`),
    isRead: boolean("is_read").notNull().default(false),
    isStarred: boolean("is_starred").notNull().default(false),
    hints: jsonb("hints").$type<Hints>().notNull().default({}),
    hasAttachments: boolean("has_attachments").notNull().default(false),
    unsubscribe: jsonb("unsubscribe").$type<Unsubscribe>(),

    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    uniqueIndex("messages_account_provider_message").on(t.accountId, t.providerMessageId),
    index("messages_user_version").on(t.userId, t.version),
    index("messages_user_sent_at").on(t.userId, t.sentAt),
    index("messages_user_from").on(t.userId, t.fromAddress),
    index("messages_user_internet_id").on(t.userId, t.internetMessageId),
    index("messages_account_thread").on(t.accountId, t.providerThreadId),
    index("messages_tag_ids").using("gin", t.tagIds),
  ],
);

// What's inside the sealed blob of an index card.
export type IndexCardContent = {
  subject: string;
  summary?: string;
  identifiers?: string[]; // order numbers, tracking numbers, amounts, names, places, dates
  keywords?: string[];
};

// The AI's notes about one message. The searchable form of an email we don't store.
export const indexCards = pgTable(
  "index_cards",
  {
    messageId: uuid("message_id")
      .primaryKey()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    // IndexCardContent as encrypted JSON.
    sealed: bytea("sealed").notNull(),
    // Keyed hashes of each normalized word in the card ("blind index"). Lets us find exact words
    // like "a-4471" without the database ever seeing the word itself.
    searchTokens: text("search_tokens").array().notNull().default(sql`'{}'::text[]`),
    // Which model/prompt wrote this card, so we can rebuild old cards when we improve them.
    generatedBy: text("generated_by"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("index_cards_user_version").on(t.userId, t.version),
    index("index_cards_search_tokens").using("gin", t.searchTokens),
  ],
);
