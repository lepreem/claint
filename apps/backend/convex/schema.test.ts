/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

test("a message with tags and an index card can be stored and found again", async () => {
  const t = convexTest(schema, modules);

  await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      email: "alex@example.com",
      sealedDataKey: new ArrayBuffer(32),
    });
    const accountId = await ctx.db.insert("accounts", {
      userId,
      provider: "fake",
      address: "alex@example.com",
      status: "active",
      syncVersion: 0,
    });
    const messageId = await ctx.db.insert("messages", {
      userId,
      accountId,
      providerMessageId: "m-001",
      providerThreadId: "t-001",
      fromAddress: "dave.kim@maplecourt.example",
      to: [{ address: "alex@example.com" }],
      cc: [],
      sentAt: Date.now(),
      location: "inbox",
      isRead: false,
      isStarred: false,
      hints: {},
      hasAttachments: false,
    });
    const tagId = await ctx.db.insert("tags", { userId, name: "Housing" });
    await ctx.db.insert("messageTags", { userId, messageId, tagId });
    await ctx.db.insert("indexCards", {
      userId,
      messageId,
      sealed: new ArrayBuffer(16),
      searchTokens: "h1 h2 h3",
    });

    const inbox = await ctx.db
      .query("messages")
      .withIndex("by_user_location_sent", (q) => q.eq("userId", userId).eq("location", "inbox"))
      .collect();
    expect(inbox.map((m) => m._id)).toEqual([messageId]);

    const tagged = await ctx.db
      .query("messageTags")
      .withIndex("by_tag", (q) => q.eq("tagId", tagId))
      .collect();
    expect(tagged.map((mt) => mt.messageId)).toEqual([messageId]);

    const found = await ctx.db
      .query("indexCards")
      .withSearchIndex("search_tokens", (q) => q.search("searchTokens", "h2").eq("userId", userId))
      .collect();
    expect(found.map((c) => c.messageId)).toEqual([messageId]);
  });
});

test("the schema rejects values outside the mailbox model", async () => {
  const t = convexTest(schema, modules);

  await expect(
    t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {
        email: "a@example.com",
        sealedDataKey: new ArrayBuffer(0),
      });
      await ctx.db.insert("accounts", {
        userId,
        // @ts-expect-error "gmail" isn't a provider we have an adapter for yet
        provider: "gmail",
        address: "a@example.com",
        status: "active",
        syncVersion: 0,
      });
    }),
  ).rejects.toThrow();
});
