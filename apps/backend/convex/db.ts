// The database behind the logic in src/: implements its interfaces with Convex's ctx.db.

import type { SyncDb } from "../src/sync";
import type { Id } from "./_generated/dataModel";
import type { DatabaseWriter } from "./_generated/server";
import { type SyncedMessage, syncedMessage } from "./schema";

export function syncDb(db: DatabaseWriter): SyncDb {
  return {
    getAccount: (accountId) => db.get(accountId),

    updateAccount: (accountId, patch) => db.patch(accountId, patch),

    async upsertMessage(account, message, seenInFullSync) {
      const existing = await findMessage(db, account._id, message.providerMessageId);
      const stamp = seenInFullSync === undefined ? {} : { seenInFullSync };
      if (existing) await db.patch(existing._id, { ...unsetSyncedFields, ...message, ...stamp });
      else await db.insert("messages", { userId: account.userId, accountId: account._id, ...message, ...stamp });
    },

    async deleteMessage(accountId, providerMessageId) {
      const message = await findMessage(db, accountId, providerMessageId);
      if (message) await deleteMessageAndAttachments(db, message._id);
    },

    async messagesSentSince(accountId, sentAt, { cursor, size }) {
      const page = await db
        .query("messages")
        .withIndex("by_account_sent", (q) => q.eq("accountId", accountId).gte("sentAt", sentAt))
        .paginate({ numItems: size, cursor });
      return { messages: page.page, cursor: page.continueCursor, done: page.isDone };
    },
  };
}

function findMessage(db: DatabaseWriter, accountId: Id<"accounts">, providerMessageId: string) {
  return db
    .query("messages")
    .withIndex("by_account_provider_message", (q) =>
      q.eq("accountId", accountId).eq("providerMessageId", providerMessageId),
    )
    .unique();
}

// Convex has no foreign keys, so nothing deletes a message's tags and index card for us. Every
// message deletion goes through here.
async function deleteMessageAndAttachments(db: DatabaseWriter, messageId: Id<"messages">) {
  const tagLinks = await db
    .query("messageTags")
    .withIndex("by_message", (q) => q.eq("messageId", messageId))
    .collect();
  const cards = await db
    .query("indexCards")
    .withIndex("by_message", (q) => q.eq("messageId", messageId))
    .collect();
  for (const row of [...tagLinks, ...cards]) await db.delete(row._id);
  await db.delete(messageId);
}

// Every synced field set to undefined. patch() leaves fields it isn't given untouched, so without
// this a field the provider stopped sending (say, the unsubscribe link) would keep its old value.
const unsetSyncedFields = Object.fromEntries(
  Object.keys(syncedMessage.fields).map((key) => [key, undefined]),
) as Partial<SyncedMessage>;
