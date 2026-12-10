import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

// Convex has no foreign keys, so nothing deletes a message's tags and index card for us. Every
// message deletion goes through here.
export async function deleteMessage(ctx: MutationCtx, messageId: Id<"messages">) {
  const tagLinks = await ctx.db
    .query("messageTags")
    .withIndex("by_message", (q) => q.eq("messageId", messageId))
    .collect();
  const cards = await ctx.db
    .query("indexCards")
    .withIndex("by_message", (q) => q.eq("messageId", messageId))
    .collect();
  for (const row of [...tagLinks, ...cards]) await ctx.db.delete(row._id);
  await ctx.db.delete(messageId);
}
