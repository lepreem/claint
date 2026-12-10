// Helpers for the messages table, shared by every function that reads or writes it.

import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

// The message with this provider id in this account, or null.
export function findMessage(ctx: QueryCtx, accountId: Id<"accounts">, providerMessageId: string) {
  return ctx.db
    .query("messages")
    .withIndex("by_account_provider_message", (q) =>
      q.eq("accountId", accountId).eq("providerMessageId", providerMessageId),
    )
    .unique();
}

// Deletes a message and everything attached to it: its tag links and its index card. Convex has
// no foreign keys, so nothing does this for us. Every message deletion goes through here.
export async function deleteMessage(ctx: MutationCtx, messageId: Id<"messages">) {
  const tagLinks = await ctx.db
    .query("messageTags")
    .withIndex("by_message", (q) => q.eq("messageId", messageId))
    .collect();
  for (const link of tagLinks) await ctx.db.delete("messageTags", link._id);

  const cards = await ctx.db
    .query("indexCards")
    .withIndex("by_message", (q) => q.eq("messageId", messageId))
    .collect();
  for (const card of cards) await ctx.db.delete("indexCards", card._id);

  await ctx.db.delete("messages", messageId);
}
