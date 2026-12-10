import { expect, test } from "bun:test";
import { describeMailProviderContract, drain, latest } from "../contract";
import type { ProviderMessage } from "../types";
import { CursorExpiredError } from "../types";
import type { FakeMailbox } from "./index";
import { createFakeAdapter, loadFakeMailbox, memoryMailboxStore, saveFakeMailbox } from "./index";

let counter = 0;

// A fresh sample mailbox in its own store, so tests don't see each other's changes. Tests change the
// mailbox from outside, the way the real provider's server would: load it, change it, save it.
function freshAccount() {
  const address = "alex@example.com";
  const store = memoryMailboxStore();
  return {
    adapter: createFakeAdapter({ address, credentials: null }, { fakeMailboxes: store }),
    load: () => loadFakeMailbox(store, address),
    save: (mailbox: FakeMailbox) => saveFakeMailbox(store, address, mailbox),
  };
}

function incoming(subject: string, sentAt = new Date()): ProviderMessage {
  counter += 1;
  return {
    providerMessageId: `new-${counter}`,
    providerThreadId: `t-new-${counter}`,
    from: { address: "someone@example.com" },
    to: [],
    cc: [],
    subject,
    sentAt,
    location: "inbox",
    providerTagNames: [],
    isRead: false,
    isStarred: false,
    hints: {},
    hasAttachments: false,
  };
}

describeMailProviderContract("fake", async () => {
  const { adapter, load, save } = freshAccount();
  return {
    adapter,
    async receive(subject) {
      const mailbox = await load();
      mailbox.deliver(incoming(subject), { text: subject });
      await save(mailbox);
    },
  };
});

test("a message removed for good shows up as a delete", async () => {
  const { adapter, load, save } = freshAccount();
  const { cursor } = await drain(adapter, null);
  const mailbox = await load();
  mailbox.remove("m-001");
  await save(mailbox);

  const { changes } = await drain(adapter, cursor);
  expect(changes).toEqual([{ type: "delete", providerMessageId: "m-001" }]);
});

test("a message that changed several times is sent once, in its latest state", async () => {
  const { adapter, load, save } = freshAccount();
  const { cursor } = await drain(adapter, null);
  const mailbox = await load();
  mailbox.update("m-001", { isRead: true });
  mailbox.update("m-001", { location: "archive" });
  await save(mailbox);

  const { changes } = await drain(adapter, cursor);
  expect(changes).toHaveLength(1);
  expect(latest(changes).get("m-001")).toMatchObject({ isRead: true, location: "archive" });
});

test("an expired cursor throws CursorExpiredError", async () => {
  const { adapter, load, save } = freshAccount();
  const { cursor } = await drain(adapter, null);
  const mailbox = await load();
  mailbox.deliver(incoming("after the cursor"));
  mailbox.forgetHistory();
  await save(mailbox);

  await expect(adapter.listChanges(cursor)).rejects.toBeInstanceOf(CursorExpiredError);
});

test("changes made during a paged first sync are not lost", async () => {
  const { adapter, load, save } = freshAccount();

  const page1 = await adapter.listChanges(null, { pageSize: 5 });
  // While the first sync is half done: a message from page 1 changes, and new mail arrives.
  const firstId =
    page1.changes[0]!.type === "upsert" ? page1.changes[0]!.message.providerMessageId : "";
  const mailbox = await load();
  mailbox.update(firstId, { location: "trash" });
  mailbox.deliver(incoming("arrived mid-sync"));
  await save(mailbox);

  const rest = await drain(adapter, page1.cursor, 5);
  const state = latest([...page1.changes, ...rest.changes]);

  expect(state.get(firstId)?.location).toBe("trash");
  expect([...state.values()].map((m) => m?.subject)).toContain("arrived mid-sync");
});

test("first sync only goes back as far as `since`", async () => {
  const { adapter } = freshAccount();
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const page = await adapter.listChanges(null, { since, pageSize: 1000 });

  expect(page.changes.length).toBeGreaterThan(0);
  for (const change of page.changes) {
    if (change.type === "upsert")
      expect(change.message.sentAt.getTime()).toBeGreaterThanOrEqual(since.getTime());
  }
});

test("only the most recent 1000 changes are remembered", async () => {
  const { adapter, load, save } = freshAccount();
  const { cursor } = await drain(adapter, null);
  const mailbox = await load();
  for (let i = 0; i < 1001; i++) mailbox.update("m-001", { isRead: i % 2 === 0 });
  await save(mailbox);

  await expect(adapter.listChanges(cursor)).rejects.toBeInstanceOf(CursorExpiredError);
});
