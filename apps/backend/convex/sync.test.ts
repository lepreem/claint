/// <reference types="vite/client" />
import {
  type FakeMailbox,
  type FakeMailboxStore,
  loadFakeMailbox,
  saveFakeMailbox,
} from "@claint/providers";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const ADDRESS = "alex@example.com";
const DAY = 24 * 60 * 60 * 1000;

async function setup() {
  const t = convexTest(schema, modules);
  const accountId = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      email: ADDRESS,
      sealedDataKey: new ArrayBuffer(0),
    });
    return ctx.db.insert("accounts", {
      userId,
      provider: "fake",
      address: ADDRESS,
      status: "active",
    });
  });
  // Tests change the fake mailbox from outside, the way the real provider's server would: load it,
  // change it, save it.
  const store: FakeMailboxStore = {
    load: (address) => t.query(internal.dev.fakeProvider.load, { address }),
    save: async (address, state) => {
      await t.mutation(internal.dev.fakeProvider.save, { address, state });
    },
  };
  const loadMailbox = () => loadFakeMailbox(store, ADDRESS);
  const saveMailbox = (mailbox: FakeMailbox) => saveFakeMailbox(store, ADDRESS, mailbox);
  // How many messages the fake provider has right now.
  const providerCount = async () => (await store.load(ADDRESS))!.messages.length;

  const sync = (pageSize?: number) => t.action(internal.sync.syncAccount, { accountId, pageSize });
  const syncState = () =>
    t.run((ctx) =>
      ctx.db
        .query("syncStates")
        .withIndex("by_account", (q) => q.eq("accountId", accountId))
        .unique(),
    );
  const messages = () => t.run((ctx) => ctx.db.query("messages").collect());
  const message = (providerMessageId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("messages")
        .withIndex("by_account_provider_message", (q) =>
          q.eq("accountId", accountId).eq("providerMessageId", providerMessageId),
        )
        .unique(),
    );
  // Our own data attached to a message: a tag and an index card.
  const annotate = (messageId: Id<"messages">) =>
    t.run(async (ctx) => {
      const message = (await ctx.db.get("messages", messageId))!;
      const tagId = await ctx.db.insert("tags", { userId: message.userId, name: "Housing" });
      await ctx.db.insert("messageTags", { userId: message.userId, messageId, tagId });
      await ctx.db.insert("indexCards", {
        userId: message.userId,
        messageId,
        sealed: new ArrayBuffer(0),
        searchTokens: "",
      });
    });
  const annotations = (messageId: Id<"messages">) =>
    t.run(async (ctx) => ({
      tags: await ctx.db
        .query("messageTags")
        .withIndex("by_message", (q) => q.eq("messageId", messageId))
        .collect(),
      cards: await ctx.db
        .query("indexCards")
        .withIndex("by_message", (q) => q.eq("messageId", messageId))
        .collect(),
    }));

  return {
    t,
    accountId,
    loadMailbox,
    saveMailbox,
    providerCount,
    sync,
    syncState,
    messages,
    message,
    annotate,
    annotations,
  };
}

test("the first sync copies the mailbox into messages, page by page", async () => {
  const { sync, providerCount, syncState, messages, message } = await setup();
  await sync(4);

  expect(await messages()).toHaveLength(await providerCount());
  expect(await message("m-001")).toMatchObject({
    fromAddress: "dave.kim@maplecourt.example",
    location: "inbox",
  });
  expect(await message("m-001")).not.toHaveProperty("subject");

  const after = (await syncState())!;
  expect(after.providerCursor).toBeDefined();
  expect(after.unfinishedFullSync).toBeUndefined();
  // One version for starting the full sync, one per saved page.
  expect(after.version).toBe(1 + Math.ceil((await providerCount()) / 4));
});

test("later syncs bring in new mail, changes and permanent deletes", async () => {
  const {
    sync,
    loadMailbox,
    saveMailbox,
    providerCount,
    messages,
    message,
    annotate,
    annotations,
  } = await setup();
  await sync();
  const doomed = (await message("m-003"))!;
  await annotate(doomed._id);
  expect((await message("m-012"))!.unsubscribe).toBeDefined();

  const mailbox = await loadMailbox();
  mailbox.deliver({ ...mailbox.mustGet("m-001").message, providerMessageId: "m-new" });
  mailbox.update("m-001", { location: "archive", isRead: true });
  mailbox.update("m-012", { unsubscribe: undefined });
  mailbox.remove("m-003");
  await saveMailbox(mailbox);
  await sync();

  expect(await messages()).toHaveLength(await providerCount());
  expect(await message("m-new")).not.toBeNull();
  expect(await message("m-001")).toMatchObject({ location: "archive", isRead: true });
  expect(await message("m-012")).not.toHaveProperty("unsubscribe");
  expect(await message("m-003")).toBeNull();
  expect(await annotations(doomed._id)).toEqual({ tags: [], cards: [] });
});

test("an expired cursor leads to a full sync that removes what the provider deleted meanwhile", async () => {
  const {
    t,
    sync,
    loadMailbox,
    saveMailbox,
    providerCount,
    syncState,
    messages,
    message,
    annotate,
    annotations,
  } = await setup();
  await sync();
  const kept = (await message("m-001"))!;
  await annotate(kept._id);
  // A message from before the full sync's window, which the full sync won't see.
  const { _id, _creationTime, ...fields } = kept;
  const old = await t.run((ctx) =>
    ctx.db.insert("messages", {
      ...fields,
      providerMessageId: "m-old",
      sentAt: Date.now() - 200 * DAY,
    }),
  );

  // While we weren't looking: a message is deleted for good, and the provider forgets its history.
  const mailbox = await loadMailbox();
  mailbox.remove("m-002");
  mailbox.forgetHistory();
  await saveMailbox(mailbox);
  await sync();

  expect(await message("m-002")).toBeNull();
  // Everything the provider has, plus m-old.
  expect(await messages()).toHaveLength((await providerCount()) + 1);
  // Messages the full sync saw are the same rows as before, with our data still attached.
  expect((await message("m-001"))!._id).toBe(kept._id);
  expect((await annotations(kept._id)).tags).toHaveLength(1);
  // Out of the window, so not ours to judge.
  expect(await t.run((ctx) => ctx.db.get("messages", old))).not.toBeNull();
  expect((await syncState())!.unfinishedFullSync).toBeUndefined();
});

test("a sync that fell behind another one saves nothing", async () => {
  const { t, accountId, sync, messages } = await setup();
  await sync();
  const before = await messages();

  const saved = await t.mutation(internal.sync.savePage, {
    accountId,
    version: 0,
    changes: [{ type: "delete", providerMessageId: "m-001" }],
    cursor: null,
  });

  expect(saved).toBeNull();
  expect(await messages()).toEqual(before);
});
