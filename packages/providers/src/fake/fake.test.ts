import { expect, test } from "bun:test";
import { describeMailProviderContract, drain, latest } from "../contract";
import type { ProviderMessage } from "../types";
import { CursorExpiredError } from "../types";
import type { FakeMailbox } from "./index";
import { changeFakeMailbox, createFakeAdapter, memoryMailboxStore } from "./index";

let counter = 0;

// A fresh sample mailbox in its own store, so tests don't see each other's changes. `provider`
// changes the mailbox from outside, the way the real provider's server would.
function freshAccount() {
  const address = "alex@example.com";
  const store = memoryMailboxStore();
  return {
    adapter: createFakeAdapter({ address, credentials: null }, { fakeMailboxes: store }),
    provider: (change: (mailbox: FakeMailbox) => void) => changeFakeMailbox(store, address, change),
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
  const { adapter, provider } = freshAccount();
  return {
    adapter,
    receive: (subject) => provider((mailbox) => mailbox.deliver(incoming(subject), { text: subject })),
  };
});

test("a message removed for good shows up as a delete", async () => {
  const { adapter, provider } = freshAccount();
  const { cursor } = await drain(adapter, null);
  await provider((mailbox) => mailbox.remove("m-001"));

  const { changes } = await drain(adapter, cursor);
  expect(changes).toEqual([{ type: "delete", providerMessageId: "m-001" }]);
});

test("a message that changed several times is sent once, in its latest state", async () => {
  const { adapter, provider } = freshAccount();
  const { cursor } = await drain(adapter, null);
  await provider((mailbox) => {
    mailbox.update("m-001", { isRead: true });
    mailbox.update("m-001", { location: "archive" });
  });

  const { changes } = await drain(adapter, cursor);
  expect(changes).toHaveLength(1);
  expect(latest(changes).get("m-001")).toMatchObject({ isRead: true, location: "archive" });
});

test("an expired cursor throws CursorExpiredError", async () => {
  const { adapter, provider } = freshAccount();
  const { cursor } = await drain(adapter, null);
  await provider((mailbox) => {
    mailbox.deliver(incoming("after the cursor"));
    mailbox.forgetHistory();
  });

  await expect(adapter.listChanges(cursor)).rejects.toBeInstanceOf(CursorExpiredError);
});

test("changes made during a paged first sync are not lost", async () => {
  const { adapter, provider } = freshAccount();

  const page1 = await adapter.listChanges(null, { pageSize: 5 });
  // While the first sync is half done: a message from page 1 changes, and new mail arrives.
  const firstId = page1.changes[0]!.type === "upsert" ? page1.changes[0]!.message.providerMessageId : "";
  await provider((mailbox) => {
    mailbox.update(firstId, { location: "trash" });
    mailbox.deliver(incoming("arrived mid-sync"));
  });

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
    if (change.type === "upsert") expect(change.message.sentAt.getTime()).toBeGreaterThanOrEqual(since.getTime());
  }
});

test("only the most recent 1000 changes are remembered", async () => {
  const { adapter, provider } = freshAccount();
  const { cursor } = await drain(adapter, null);
  await provider((mailbox) => {
    for (let i = 0; i < 1001; i++) mailbox.update("m-001", { isRead: i % 2 === 0 });
  });

  await expect(adapter.listChanges(cursor)).rejects.toBeInstanceOf(CursorExpiredError);
});
